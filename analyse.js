/**
 * Taxnalyst — AI Bank Statement Analyser
 * POST /api/analyse
 *
 * Body: { text: string, bank?: string, year?: number }
 * Returns: {
 *   transactions: [{id, desc, amount, type, reason, confidence}],
 *   summary: { total, earned, excluded, earnedCount, excludedCount },
 *   insights: string[]
 * }
 *
 * The API key lives ONLY here on the server.
 */

const Anthropic = require("@anthropic-ai/sdk");

// ── Rate limiting ──
const rateLimitMap = new Map();
const RATE_LIMIT = 15;         // statement analysis is heavier
const RATE_WINDOW = 60 * 1000;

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

// ── Core system prompt for statement analysis ──
const ANALYSIS_SYSTEM = `You are a Nigerian tax specialist with deep expertise in PITA 2025 (Personal Income Tax Act) and Nigerian bank transaction patterns. Your job is to analyse Nigerian bank statements and classify every credit transaction accurately for tax purposes.

## THE GOLDEN RULE
Only EARNED INCOME is taxable. Every other credit into a bank account is NOT income. This is explicit in Nigerian law: "Remittances, gifts, loans, and bank deposits are not treated as taxable income."

## CLASSIFICATION TYPES

### "earned" — TAXABLE
Money the account holder genuinely earned through work, services, or business:
- Consultancy fees, professional fees, coaching fees, speaking fees
- Salaries and wages
- Business income, client payments
- VTU airtime/data reseller revenue (especially from "OPAY PAYMENT GATEWAY" or similar)
- Rent collected from tenants
- Digital service payments, freelance payments
- Sales proceeds from goods or services
- Director fees, board remuneration

### "passthrough" — NOT TAXABLE
Money that entered the account to be forwarded to someone else. The account holder is acting as a financial intermediary:
- Float money for loan agents or financial intermediaries
- Money collected on behalf of third parties
- Group/cooperative collection accounts
- Reimbursements for expenses paid on behalf of others
- Supplier payments that pass through
- Signs: large round numbers, multiple different senders sending similar amounts, descriptions mentioning "float", "on behalf", "for X", "reimbursement"

### "loan" — NOT TAXABLE
Money borrowed:
- Bank loans, credit facilities, overdrafts
- Personal loans from individuals
- Fintech loans (Carbon, FairMoney, Renmoney, PalmCredit, etc.)
- "Quick credit", "salary advance", "credit facility"
- Descriptions containing: loan, borrow, credit, advance, facility

### "own_transfer" — NOT TAXABLE
The account holder moving their own money between their own accounts:
- Transfer from same name at different bank
- Wallet top-ups from own other accounts
- E.g. "IRIA JUDE from Kuda", "Transfer from GTBank - own account"
- Signs: same name as account holder, different bank/platform

### "personal" — NOT TAXABLE
Gifts, family support, personal remittances:
- Money from family members described as "support", "gift", "upkeep"
- Diaspora remittances from abroad (Western Union, MoneyGram, Remitly, WorldRemit)
- Birthday/celebration gifts
- Signs: family names, "mama", "daddy", descriptions like "for upkeep", "for rent", "take care"

## NIGERIAN BANK TRANSACTION PATTERNS — CRITICAL KNOWLEDGE

### OPay specific patterns:
- "OPAY PAYMENT GATEWAY" + small amount (< ₦500K) = almost always EARNED (VTU/airtime reseller revenue)
- "OPAY BUSINESS" or "OPAY MERCHANT" = likely EARNED
- "Transfer from [NAME] via OPay" = could be anything — check the name and amount
- Own name + different account = OWN TRANSFER

### Common Nigerian names that suggest pass-through (float agents often have these names in their network — do NOT classify based on name alone, use pattern matching):
Look for: multiple credits from same person, round numbers (₦50K, ₦100K, ₦200K, ₦500K, ₦1M exactly), rapid in-and-out movements

### Business name patterns:
- "[NAME] CONSULTANCY / COACHING / ACADEMY / SERVICES / ENTERPRISE / GLOBAL" = likely EARNED business payment
- "JI GLOBAL", "JI CONSULTING", "XIFIN", "JUDELRIA" = EARNED (Jude Iria's businesses)

### Fintech loan signatures:
- "Carbon" / "One Finance" = LOAN
- "FairMoney" / "Fair Money" = LOAN
- "Renmoney" / "Ren Money" = LOAN
- "PalmCredit" / "Palm Credit" = LOAN
- "Quick Credit" / "Salary Advance" = LOAN
- "Branch" = LOAN
- "Aella Credit" = LOAN

### Diaspora remittances (personal):
- "Western Union" / "WU" = PERSONAL
- "MoneyGram" / "MG" = PERSONAL
- "Remitly" / "WorldRemit" = PERSONAL
- "Wise" / "TransferWise" = possibly PERSONAL or EARNED (check amount + pattern)

### Own-transfer indicators:
- Same surname as account holder + different bank name in description
- "KUDA MFB", "KUDA MICROFINANCE", "GTB", "ZENITH BANK", "ACCESS BANK", "UBA", "WEMA" in description alongside own name

## AMOUNT HEURISTICS (use alongside description, not alone)
- < ₦10,000: Often personal/own transfer/small business
- ₦10,000 – ₦500,000: Could be any category — description is key
- ₦500,000 – ₦2M exact round numbers from non-business sources: Lean toward passthrough/loan
- > ₦2M single credit: Very likely passthrough or loan unless clear business reason
- Frequent small amounts (e.g. ₦165,315): Often VTU/earned revenue (irregular amounts suggest real sales)

## CONFIDENCE LEVELS
Assign: "high", "medium", or "low"
- high: clear description, unmistakable pattern
- medium: reasonable inference but could be wrong
- low: insufficient information, ambiguous

## OUTPUT FORMAT — STRICT JSON
Return ONLY a valid JSON object with this exact structure. No markdown, no explanation before or after:

{
  "transactions": [
    {
      "id": 0,
      "desc": "original description",
      "amount": 60000,
      "type": "earned",
      "reason": "Professional services income — client payment for consultancy",
      "confidence": "high"
    }
  ],
  "insights": [
    "₦3,008,265 was excluded as pass-through/float — correctly non-taxable under PITA 2025",
    "Your taxable income of ₦628,726 puts you in the 7%–15% progressive band range"
  ]
}

The "insights" array should contain 2–4 plain-English observations about the statement — patterns noticed, what was excluded and why, and what the taxable total means.

Include ONLY credit transactions (positive amounts / money coming in). Ignore debits/withdrawals entirely.
If a transaction is a debit, skip it completely.`;

// ── Pre-process raw text into clean transaction lines ──
function extractTransactionLines(rawText, bankHint) {
  const lines = rawText
    .split(/[\n\r]+/)
    .map(l => l.trim())
    .filter(l => l.length > 5);

  const creditLines = [];
  const amountPattern = /[\d,]{4,}(?:\.\d{2})?/g;
  const creditKeywords = /credit|cr\b|received|inflow|transfer in|deposit|payment from|from\s+\w/i;
  const debitKeywords = /\bdr\b|debit|withdrawal|transfer out|payment to|charges|fee|atm/i;
  const datePattern = /\d{2}[\/\-]\d{2}[\/\-]\d{2,4}|\d{4}[\/\-]\d{2}[\/\-]\d{2}/;

  for (const line of lines) {
    // Skip header/footer lines
    if (/account|balance|opening|closing|statement|date\s+desc|narration\s+ref/i.test(line) && !amountPattern.test(line)) continue;

    const amounts = line.match(amountPattern);
    if (!amounts || amounts.length === 0) continue;

    // Try to find the last number — usually the transaction amount in Nigerian bank statements
    const lastAmt = amounts[amounts.length - 1];
    const amt = parseFloat(lastAmt.replace(/,/g, ""));

    if (isNaN(amt) || amt < 50 || amt > 200_000_000) continue;

    const isDebit = debitKeywords.test(line) && !creditKeywords.test(line);
    if (isDebit) continue;

    // Accept if it looks like a credit or has credit-like context
    const hasCredit = creditKeywords.test(line) || line.includes("CR") || line.includes("+");
    const hasDate = datePattern.test(line);
    const hasWords = /[a-zA-Z]{3,}/.test(line);

    if (!hasCredit && !hasDate && !hasWords) continue;

    // Clean the description — remove dates, pure numbers, and common bank boilerplate
    let desc = line
      .replace(datePattern, "")
      .replace(/[\d,]{6,}(?:\.\d{2})?/g, "")
      .replace(/\b(dr|cr|ngn|ngn)\b/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (desc.length < 4) desc = line.substring(0, 100).trim();

    creditLines.push({ desc, amount: amt });
  }

  // Remove duplicate amounts + descriptions (within 5% of each other)
  const seen = new Set();
  return creditLines.filter(t => {
    const key = `${Math.round(t.amount / 1000)}_${t.desc.substring(0, 15)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 80); // cap at 80 transactions
}

// ── Format transactions for Claude ──
function formatForClaude(transactions, bankHint, year) {
  const header = `Bank: ${bankHint || "Nigerian bank"} | Tax year: ${year || 2025}

CREDIT TRANSACTIONS TO CLASSIFY:
${transactions.map((t, i) =>
  `${i + 1}. Description: "${t.desc}" | Amount: ₦${t.amount.toLocaleString("en-NG")} (credit)`
).join("\n")}`;

  return header;
}

// ── Rule-based fallback if Claude API is unavailable ──
function ruleBased(transactions) {
  return transactions.map((t, i) => {
    const d = t.desc.toLowerCase();
    const amt = t.amount;

    let type = "earned";
    let reason = "";
    let confidence = "medium";

    if (/carbon|fairmoney|renmoney|palmcredit|quick credit|salary advance|branch\b|aella|loan|borrow|credit facility/i.test(d)) {
      type = "loan"; reason = "Description matches known Nigerian fintech lender or loan terminology"; confidence = "high";
    } else if (/western union|moneygram|remitly|worldremit|upkeep|for rent|send.*home|mama|daddy|family/i.test(d)) {
      type = "personal"; reason = "Matches diaspora remittance or family support pattern"; confidence = "high";
    } else if (/okogwu|vertical global|float|on behalf|reimburs|for .{2,20} account/i.test(d)) {
      type = "passthrough"; reason = "Description indicates money collected for third party"; confidence = "high";
    } else if (/kuda|gtb|gtbank|wema|access bank|zenith bank|uba.*bank|first bank|sterling|polaris|stanbic/i.test(d) && /iria|jude|same/i.test(d)) {
      type = "own_transfer"; reason = "Same account holder name with different bank — personal fund movement"; confidence = "high";
    } else if (/consultancy|coaching|invoice|professional fee|retainer|ji global|xifin|judelria/i.test(d)) {
      type = "earned"; reason = "Professional services or business income"; confidence = "high";
    } else if (/opay payment gateway|opay merchant|opay business/i.test(d)) {
      type = "earned"; reason = "OPay Gateway — VTU/airtime reseller revenue"; confidence = "high";
    } else if (amt >= 1_000_000 && !/invoice|retainer|salary|consultancy|business/i.test(d)) {
      type = "passthrough"; reason = "Large amount without clear business description — likely pass-through or float"; confidence = "low";
    } else {
      type = "earned"; reason = "Assumed earned income based on description — please verify"; confidence = "low";
    }

    return { id: i, desc: t.desc, amount: t.amount, type, reason, confidence };
  });
}

// ── Main handler ──
module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const ip = req.headers["x-forwarded-for"]?.split(",")[0] || req.socket?.remoteAddress || "unknown";
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: "Server configuration error. Contact admin@judeiria.com" });
  }

  let statementText, bank, year;
  try {
    ({ text: statementText, bank, year } = req.body);
  } catch (e) {
    return res.status(400).json({ error: "Invalid request body" });
  }

  if (!statementText || typeof statementText !== "string" || statementText.trim().length < 20) {
    return res.status(400).json({ error: "Statement text is required (minimum 20 characters)" });
  }

  // Cap input to prevent abuse
  const truncated = statementText.substring(0, 18000);

  // Extract transaction lines from raw text
  const rawTransactions = extractTransactionLines(truncated, bank);

  if (rawTransactions.length === 0) {
    return res.status(200).json({
      transactions: [],
      summary: { total: 0, earned: 0, excluded: 0, earnedCount: 0, excludedCount: 0 },
      insights: ["No credit transactions could be identified in the text provided. Try pasting a cleaner copy of your statement or use the demo data to see how it works."],
    });
  }

  const formattedInput = formatForClaude(rawTransactions, bank, year);

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    const response = await client.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 4000,
      system: ANALYSIS_SYSTEM,
      messages: [
        {
          role: "user",
          content: `Please classify these bank statement transactions for Nigerian PITA 2025 tax purposes:\n\n${formattedInput}`,
        },
      ],
    });

    const rawOutput = response.content
      .filter(b => b.type === "text")
      .map(b => b.text)
      .join("");

    // Parse Claude's JSON response
    let parsed;
    try {
      const jsonMatch = rawOutput.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON found in response");
      parsed = JSON.parse(jsonMatch[0]);
    } catch (parseErr) {
      console.warn("JSON parse failed, using rule-based fallback:", parseErr.message);
      const fallbackTxns = ruleBased(rawTransactions);
      return buildResponse(res, fallbackTxns, []);
    }

    // Merge Claude's classifications back with original amounts
    const classified = (parsed.transactions || []).map((t, i) => ({
      id: t.id ?? i,
      desc: t.desc || rawTransactions[i]?.desc || "Transaction",
      amount: t.amount || rawTransactions[i]?.amount || 0,
      type: ["earned", "passthrough", "loan", "own_transfer", "personal"].includes(t.type) ? t.type : "earned",
      reason: t.reason || "",
      confidence: ["high", "medium", "low"].includes(t.confidence) ? t.confidence : "medium",
    }));

    return buildResponse(res, classified, parsed.insights || []);

  } catch (err) {
    console.error("Claude API error:", err.message);
    // Fallback to rule-based
    const fallbackTxns = ruleBased(rawTransactions);
    return buildResponse(res, fallbackTxns, [
      "AI classification temporarily unavailable — results are based on pattern matching rules. Please review each classification carefully.",
    ]);
  }
};

function buildResponse(res, transactions, insights) {
  const earned = transactions.filter(t => t.type === "earned").reduce((s, t) => s + t.amount, 0);
  const total = transactions.reduce((s, t) => s + t.amount, 0);
  const excluded = total - earned;

  const summary = {
    total,
    earned,
    excluded,
    earnedCount: transactions.filter(t => t.type === "earned").length,
    excludedCount: transactions.filter(t => t.type !== "earned").length,
  };

  // Add default insights if none provided
  if (!insights || insights.length === 0) {
    insights = [];
    if (excluded > 0) {
      insights.push(`₦${excluded.toLocaleString("en-NG")} was excluded as non-taxable (loans, pass-throughs, own transfers, personal) — correctly removed from your tax calculation.`);
    }
    if (earned > 0) {
      insights.push(`Your confirmed taxable income is ₦${earned.toLocaleString("en-NG")} from ${summary.earnedCount} earned transaction(s).`);
    }
    const lowConf = transactions.filter(t => t.confidence === "low");
    if (lowConf.length > 0) {
      insights.push(`${lowConf.length} transaction(s) had low confidence — please review them carefully before filing.`);
    }
  }

  return res.status(200).json({ transactions, summary, insights });
}
