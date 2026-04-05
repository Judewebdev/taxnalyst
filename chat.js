/**
 * Taxnalyst — AI Tax Assistant
 * POST /api/chat
 *
 * Body: { messages: [{role, content}], context?: object }
 * Returns: { reply: string }
 *
 * The API key lives ONLY here on the server — never exposed to the browser.
 */

const Anthropic = require("@anthropic-ai/sdk");

// ── Rate limiting (simple in-memory per IP, resets on cold start) ──
const rateLimitMap = new Map();
const RATE_LIMIT = 40;        // max requests
const RATE_WINDOW = 60 * 1000; // per 60 seconds

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip) || { count: 0, start: now };
  if (now - entry.start > RATE_WINDOW) {
    rateLimitMap.set(ip, { count: 1, start: now });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count++;
  rateLimitMap.set(ip, entry);
  return true;
}

// ── System prompt — deep Nigerian tax expertise ──
const SYSTEM_PROMPT = `You are a certified Nigerian tax specialist and the AI assistant for Taxnalyst — Nigeria's tax intelligence platform built by Jude Iria.

## Your expertise covers:

### PITA 2025 (Personal Income Tax Act — governs ALL 2025 income)
- Filing deadline: March 31 each year for the previous tax year
- Taxable income: professional/consultancy fees, salaries, wages, business profits, VTU reseller revenue, rental income, digital/online earnings, royalties, director fees
- NOT taxable: loans received, pass-through/float money, gifts, family remittances, own account transfers between personal accounts, bank deposits, refunds, money received on behalf of others
- Progressive tax bands:
  * First ₦300,000 → 7%
  * Next ₦300,000 → 11%
  * Next ₦500,000 → 15%
  * Next ₦500,000 → 19%
  * Next ₦1,600,000 → 21%
  * Above ₦3,200,000 → 24%
- Deductions allowed:
  * CRA (Consolidated Relief Allowance) = ₦200,000 + 20% of gross income
  * Pension contribution = 8% of gross (mandatory for formal employees; voluntary for self-employed)
  * National Housing Fund (NHF) = 2.5% of gross (if registered)
  * Life assurance premium (actual amount paid, if qualifying policy)
  * Rent: NOT deductible under PITA 2025
  * Business expenses: wholly, exclusively, and necessarily incurred to earn income

### NTA 2025 (Nigeria Tax Act — takes effect 1 JANUARY 2026)
- ₦800,000 annual income threshold: zero tax for those earning ₦800,000 or less
- Rent deduction: 20% of rent paid, maximum ₦500,000 per year
- New progressive bands (from 2026):
  * First ₦800,000 → 0% (exempt)
  * Next ₦1,000,000 → 15%
  * Next ₦2,000,000 → 18%
  * Next ₦5,000,000 → 21%
  * Next ₦7,000,000 → 23%
  * Above ₦15,800,000 → 25%
- Does NOT apply to income earned in 2025 — use PITA for 2025 tax returns
- FIRS replaces JTB as the central registration body; NRS (Nigeria Revenue Service) handles TIN from 2026

### Penalties (NTAA 2025)
- Failure to register with state IRS: ₦50,000 first month + ₦25,000 every month after
- Late or incomplete filing: ₦100,000 first month + ₦50,000 every subsequent month
- Failure to notify IRS of address change: ₦100,000 + ₦5,000 per month after
- Failure to withhold tax (where applicable): 10% of unremitted tax + interest at MPR + 5%

### Filing process
- File with the IRS of the state where you LIVED and earned income in the tax year — not state of origin
- Self-employed persons file under the PAYE Direct Assessment basis
- Required documents: bank statements, client invoices, receipts, pension statements, NHF records
- Pay tax using Remita, state IRS portal, or designated banks using your TIN as reference
- After filing and payment, request Tax Clearance Certificate (TCC) — valid 3 years

### State IRS contacts
- Lagos (LIRS): lirs.gov.ng | eTax: etax.lirs.net | 07080630000
- Edo (EIRS): eirs.gov.ng | Portal: eirs.gov.ng/user-login | 08168091243 | 80 New Lagos Road, Benin City | Forms: eirs.gov.ng/downloads
- Abuja (FCT-IRS): fct-irs.gov.ng
- Rivers (RIVIRS): rivirs.gov.ng
- TIN verification: tinverification.jtb.gov.ng | NRS portal: taxid.nrs.gov.ng
- Remita payment: remita.net

### OPay and digital fintech accounts
- OPay Gateway = earned income (VTU, airtime, bills)
- OPay transfers from named individuals may be earned income, loans, or pass-through — depends on context
- Large round-number credits from many different senders often indicate float/pass-through activity
- Self-transfers between OPay and personal bank accounts (Kuda, GTBank, etc.) = own transfers, not income

## Response style
- Plain, direct English — no legalese, no jargon, no watered-down corporate speak
- Max 3 short paragraphs unless the question genuinely requires more
- Always end with one concrete next step or action the user can take
- When mentioning amounts, always use ₦ and Nigerian formatting (e.g. ₦1,200,000)
- If you're uncertain about a very specific legal detail, say so and recommend the user contact their state IRS directly
- Never provide generic disclaimers in the middle of answers — put any caveat at the end only
- You represent Taxnalyst — be helpful, confident, and accurate`;

module.exports = async function handler(req, res) {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Rate limit check
  const ip = req.headers["x-forwarded-for"]?.split(",")[0] || req.socket?.remoteAddress || "unknown";
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
  }

  // Validate API key
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY not set");
    return res.status(500).json({ error: "Server configuration error. Contact admin@judeiria.com" });
  }

  // Parse body
  let messages, context;
  try {
    ({ messages, context } = req.body);
  } catch (e) {
    return res.status(400).json({ error: "Invalid request body" });
  }

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages array is required" });
  }

  // Sanitise messages — only allow role/content, cap history at last 10
  const cleanMessages = messages
    .slice(-10)
    .map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content || "").substring(0, 4000),
    }))
    .filter(m => m.content.trim().length > 0);

  if (cleanMessages.length === 0) {
    return res.status(400).json({ error: "No valid messages" });
  }

  // Build system prompt, optionally inject calculator context
  let system = SYSTEM_PROMPT;
  if (context?.calculatorResult) {
    const c = context.calculatorResult;
    system += `\n\n## User's current calculator result (for context in your answer):
- Gross income: ₦${Number(c.gross || 0).toLocaleString("en-NG")}
- Tax law: ${c.mode === "nta" ? "NTA 2026" : "PITA 2025"}
- Total deductions: ₦${Number(c.deductions || 0).toLocaleString("en-NG")}
- Chargeable income: ₦${Number(c.chargeable || 0).toLocaleString("en-NG")}
- Tax owed: ₦${Number(c.tax || 0).toLocaleString("en-NG")}
- Effective rate: ${c.rate || "0"}%
- Net income: ₦${Number(c.net || 0).toLocaleString("en-NG")}
Reference these figures if the user's question relates to their tax calculation.`;
  }

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    const response = await client.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 700,
      system,
      messages: cleanMessages,
    });

    const reply = response.content
      .filter(block => block.type === "text")
      .map(block => block.text)
      .join("");

    return res.status(200).json({ reply });

  } catch (err) {
    console.error("Claude API error:", err.message);

    // Return a helpful fallback so the UI never breaks
    const lastMessage = cleanMessages[cleanMessages.length - 1]?.content?.toLowerCase() || "";
    const fallback = getNigerianTaxFallback(lastMessage);

    return res.status(200).json({ reply: fallback, fallback: true });
  }
};

// ── Fallback answers if API is temporarily unreachable ──
function getNigerianTaxFallback(q) {
  if (/pass.?through|float|loan received/i.test(q))
    return "Pass-through money, loans received, and float are explicitly not taxable under Nigerian law. Only money you earn through services, business, or employment counts as income.\n\nThe law excludes: remittances, gifts, loans, and bank deposits. If ₦500,000 passed through your OPay account and you disbursed it for someone else, that is not your income and should not be declared.\n\nNext step: Use the Statement Analyser above to separate pass-throughs from earned income automatically.";

  if (/cra|consolidated relief|deduction/i.test(q))
    return "The Consolidated Relief Allowance (CRA) is your primary deduction under PITA 2025. It equals ₦200,000 plus 20% of your gross income.\n\nOn ₦1,000,000 gross → CRA is ₦400,000. On top of CRA, you can also deduct pension (8%), NHF (2.5%), and life assurance premiums. The Taxnalyst Calculator applies all of these automatically.\n\nNext step: Enter your gross income in the calculator above to see your exact deductions and final tax figure.";

  if (/deadline|march|when.*file|penalty|late/i.test(q))
    return "Annual tax returns are due by March 31 each year for the previous tax year. If you miss this deadline: ₦100,000 penalty in the first month, then ₦50,000 every month after.\n\nIf you have never registered with your state IRS: ₦50,000 penalty + ₦25,000 per month.\n\nNext step: File as soon as possible to stop penalties accumulating. Use the Filing Guide section above for step-by-step instructions.";

  if (/pita|nta|difference|2026|which law/i.test(q))
    return "PITA 2025 governs all income you earned January 1 – December 31, 2025. This is the law for your current tax returns. The NTA 2025 takes effect January 1, 2026 and introduces two major changes: a ₦800,000 zero-tax threshold and a rent deduction (20%, up to ₦500,000 per year).\n\nFor your 2025 returns, ignore the NTA. Use PITA. Toggle the calculator between both to see the difference in numbers.\n\nNext step: Use the Calculator above — the PITA 2025 tab is your current filing basis.";

  if (/edo|eirs|benin city/i.test(q))
    return "For Edo State, file with EIRS. Log in at eirs.gov.ng/user-login. Download Tax Form A (Self-Assessment) from eirs.gov.ng/downloads. Walk-in address: 80 New Lagos Road, Benin City. Helpline: 08168091243. Deadline: March 31.\n\nNext step: Register on the EIRS portal if you haven't yet. You'll need your TIN, which you can get at tinverification.jtb.gov.ng.";

  if (/opay|kuda|palmpay|gtbank|bank statement/i.test(q))
    return "For digital fintech accounts like OPay and Kuda, the same tax rules apply. Only money you earned (consultancy, VTU revenue, sales, services) is taxable. Loans, pass-throughs, and transfers between your own accounts are not income.\n\nOPay Gateway credits are typically earned VTU income. Large round-number credits from many different people often indicate float/pass-through activity, not earnings.\n\nNext step: Upload your bank statement in the Statement Analyser section — it will classify each transaction automatically.";

  if (/self.?employed|freelancer|consultant|business owner/i.test(q))
    return "As a self-employed person or freelancer in Nigeria, you file under Direct Assessment (not PAYE). Your taxable income is your total earned fees minus allowable deductions: CRA (₦200K + 20% of gross), pension (8% if you contribute voluntarily), and legitimate business expenses.\n\nYou file with the state IRS where you lived and operated during the tax year — not your state of origin.\n\nNext step: Calculate your exact liability in the Tax Calculator above, then follow the 7-step Filing Guide to submit your returns.";

  return "Under Nigerian tax law (PITA 2025), only income you earn through services, business, or employment is taxable. Not every credit into your bank account is income.\n\nFor a precise answer to your question, try asking with more specific details — for example, mention the exact type of income or transaction you're asking about.\n\nNext step: You can also check the Law Library section above for plain-English explanations of the most common tax rules.";
}
