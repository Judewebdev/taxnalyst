# Taxnalyst — Deployment Guide

## Project structure

```
taxnalyst/
├── api/
│   ├── chat.js          ← AI Tax Assistant (POST /api/chat)
│   └── analyse.js       ← Statement Analyser  (POST /api/analyse)
├── index.html           ← Frontend (all pages)
├── founder.jpg          ← Your photo
├── manifest.json        ← PWA manifest
├── vercel.json          ← Vercel config (routes, headers)
├── package.json         ← Node.js dependencies
└── .env.example         ← Shows what env vars to set
```

## Deploy to Vercel (5 minutes)

### Step 1 — Sign up
Go to vercel.com → sign up free (use Google or GitHub)

### Step 2 — Deploy
**Option A — Drag & drop:**
- Go to vercel.com/new
- Drag this entire project folder onto the page
- Click Deploy

**Option B — Vercel CLI:**
```bash
npm i -g vercel
cd taxnalyst-backend
vercel
```

### Step 3 — Add your API key (CRITICAL)
The app won't work without this step.

1. In Vercel: go to your project → **Settings → Environment Variables**
2. Add a new variable:
   - **Name:** `ANTHROPIC_API_KEY`
   - **Value:** your key from console.anthropic.com
   - **Environment:** Production, Preview, Development (tick all three)
3. Click **Save**
4. **Redeploy** — go to Deployments tab → click the three dots on latest → Redeploy

### Step 4 — Set your domain name
- Vercel Settings → Domains → change project name to "taxnalyst"
- Your URL becomes: **taxnalyst.vercel.app**

---

## Get your Anthropic API key

1. Go to console.anthropic.com
2. Sign up or log in
3. Click **API Keys** → **Create Key**
4. Copy the key (starts with `sk-ant-...`)
5. Paste it into Vercel Environment Variables as shown above

---

## How the backend works

### POST /api/chat
Handles AI Tax Assistant conversations.

**Request:**
```json
{
  "messages": [
    { "role": "user", "content": "Is my OPay float money taxable?" }
  ],
  "context": {
    "calculatorResult": {
      "gross": 1000000,
      "tax": 36400,
      "rate": "3.6",
      "net": 963600,
      "chargeable": 520000,
      "deductions": 480000,
      "mode": "pita"
    }
  }
}
```

**Response:**
```json
{
  "reply": "Float money is not taxable under Nigerian law..."
}
```

### POST /api/analyse
Analyses bank statement text and classifies transactions.

**Request:**
```json
{
  "text": "raw bank statement text...",
  "bank": "OPay",
  "year": 2025
}
```

**Response:**
```json
{
  "transactions": [
    {
      "id": 0,
      "desc": "Transfer from JI Global Consultancy Ltd",
      "amount": 60000,
      "type": "earned",
      "reason": "Professional services income — client payment",
      "confidence": "high"
    }
  ],
  "summary": {
    "total": 2231041,
    "earned": 628726,
    "excluded": 1602315,
    "earnedCount": 5,
    "excludedCount": 7
  },
  "insights": [
    "₦1,602,315 was excluded as non-taxable (pass-throughs, loans, own transfers)",
    "Your confirmed taxable income is ₦628,726 from 5 transactions"
  ]
}
```

## Transaction types
| Type | Taxable | Description |
|------|---------|-------------|
| `earned` | ✅ Yes | Fees, salaries, business income, VTU revenue |
| `passthrough` | ❌ No | Float money, collected for others |
| `loan` | ❌ No | Borrowed money, fintech loans |
| `own_transfer` | ❌ No | Own accounts, different banks |
| `personal` | ❌ No | Gifts, family support, remittances |

## Security
- API key is stored in Vercel env vars — never exposed to the browser
- Rate limiting: 40 req/min for chat, 15 req/min for analysis
- Input is sanitised and capped before sending to Claude
- CORS headers configured in vercel.json

## Support
- Email: admin@judeiria.com
- WhatsApp: +234 903 524 0907
- Website: judeiria.com
