# AI Context: ONDC FIS12 Pramaan Integration — Resume Guide

> **Read this first** before touching any code. This file exists so any AI assistant
> can instantly understand the current state of this project and resume work without
> losing context.

---

## 1. Project Overview

This is a **Node.js BPP (Buyer-side Platform Provider)** server for the **ONDC FIS12
Personal Loan** flow, integrated with **FatakPay** as the lender and tested via the
**Pramaan automated buyer bot** at `https://pramaan.ondc.org`.

- **Server:** Node.js + Express, port 3000
- **DB:** PostgreSQL (via Sequelize ORM + raw `pg`)
- **Tunnel:** ngrok (needed to expose localhost to Pramaan)
- **Key env vars:** `BPP_ID`, `BPP_URI` (ngrok URL), `BAP_URI`

### Directory Structure (critical files only)

```
friend_repo/
├── app/server.js              # Express app bootstrap, static file serving
├── routes/pramaan_bpp.js      # ALL ONDC route handlers (main file we edit)
├── services/ondcServices.js   # Business logic / state machine
├── services/fatakpay_service.js # FatakPay API calls
├── repository/
│   ├── TransactionRepository.js
│   ├── SubmissionRepository.js
│   ├── OfferRepository.js
│   ├── BankDetailsRepository.js
│   └── EmandateRepository.js
├── public/forms/
│   ├── loan-amount.html       # F01 — Personal Loan application form
│   ├── loan-adjustment.html   # F02 — Loan adjustment form
│   ├── kyc.html               # F03 — KYC form
│   ├── bank-details.html      # F04 — Bank/account details form
│   └── emandate.html          # F05 — E-Mandate authorization form
└── AI_CONTEXT.md              # ← this file
```

### Reference Repository (working version)

**https://github.com/adrianYT028/backend_vitto**

This is a friend's repo that was confirmed working through the Account Details (F04)
stage. Use it as the reference for form structure and payload format. The repo may be
private — try browsing it via browser if raw URLs 404.

---

## 2. ONDC FIS12 Flow Map

The Pramaan bot drives this flow automatically. Each step requires an ACK + async callback.

```
/search  →  on_search  (BPP returns loan catalog)
/select  →  on_select  (BPP returns F01 loan form URL)
  [User fills F01 — POST /forms/personal-loan]
  → unsolicited on_status (F01, APPROVED)
/select  →  on_select  (BPP returns F02 loan-adjustment form URL)
  [User fills F02 — POST /forms/loan-adjustment]
  → unsolicited on_status (F02, APPROVED)
/select  →  on_select  (BPP returns F03 KYC form URL)
  [User fills F03 — POST /forms/kyc]
  → unsolicited on_status (F03, APPROVED)
/init    →  on_init    (BPP returns F04 bank-details form URL)
  [User fills F04 — POST /forms/submit-bank-details]
  → unsolicited on_status (F04, APPROVED)
/init    →  on_init    (BPP returns F05 emandate form URL)
  [User fills F05 — POST /forms/submit-emandate]
  → unsolicited on_status (F05, APPROVED)
/confirm →  on_confirm (BPP confirms loan, returns DISBURSED state)
```

**Critical rule:** After EVERY form submission, the BPP must send an **unsolicited
`on_status` callback** to the BAP URI. Without this, Pramaan stays stuck at PENDING.

---

## 3. Transaction Stage Machine

Stages stored in `transactions.current_stage` column:

| Stage | Meaning |
|-------|---------|
| `INITIATED` | Transaction created by /search |
| `F02_OFFERED` | Loan offer sent (select_1 done) |
| `F02_SUBMITTED` | Loan adjustment form submitted |
| `KYC_OFFERED` | KYC form URL sent (select_2 done) |
| `KYC_SUBMITTED` | KYC form filled and saved |
| `BANK_DETAILS_SUBMITTED` | Bank details form saved |
| `EMANDATE_INITIALIZED` | E-Mandate init sent to FatakPay |
| `CONFIRM` | E-Mandate authorized, ready for confirm |

The `/select` handler in `ondcServices.js` (line ~662) branches on this stage:
- `F02_OFFERED` or `F02_SUBMITTED` → deliver KYC form (F03)
- `KYC_SUBMITTED` or `BANK_DETAILS_SUBMITTED` → return `KYC_COMPLETED` signal (skip on_select)
- default → deliver loan offer (F02)

---

## 4. Form IDs (CRITICAL — Pramaan is strict)

All form IDs use **zero (0)**, NOT letter **O**:

| Form | ID | Route served | Submits to |
|------|----|-------------|-----------|
| Personal Loan | `F01` | `GET /forms/personal-loan` | `POST /forms/personal-loan` |
| Loan Adjustment | `F02` | `GET /forms/loan-adjustment` | `POST /forms/loan-adjustment` |
| KYC | `F03` | `GET /forms/kyc` | `POST /forms/kyc` |
| Bank Details | `F04` | `GET /forms/bank-details` | `POST /forms/submit-bank-details` |
| E-Mandate | `F05` | `GET /forms/emandate` | `POST /forms/submit-emandate` |

---

## 5. on_status Payload Template

Every unsolicited on_status must follow this exact structure:

```json
{
  "order": {
    "id": "<transaction_id>",
    "status": "IN_PROGRESS",
    "provider": { "id": "FATAKPAY_PROV_1" },
    "items": [{
      "id": "ITEM_PERSONAL_LOAN_001",
      "xinput": {
        "form": { "id": "F01" },
        "form_response": {
          "status": "APPROVED",
          "submission_id": "<SUB_uuid>"
        }
      }
    }],
    "fulfillments": [{
      "state": { "descriptor": { "code": "APPLICATION_SUBMITTED" } }
    }]
  }
}
```

**Fulfillment state codes per form:**
- F01 → `APPLICATION_SUBMITTED`
- F02 → `OFFER_ACCEPTED`
- F03 → `KYC_COMPLETED`
- F04 → `BANK_DETAILS_SUBMITTED`
- F05 → `EMANDATE_AUTHORIZED`

**BAP URI for Pramaan (hardcoded in the unsolicited callbacks):**
```
https://pramaan.ondc.org/beta/preprod/mock/buyer
```

---

## 6. on_select Payload Rules

The `/select` → `on_select` payload must NOT include:
- ❌ `multiple_submissions` (causes Pramaan validation error)
- ❌ `resubmit` (not in FIS12 schema)

The form `xinput` inside `on_select` should look like:
```json
{
  "xinput": {
    "head": {
      "descriptor": { "name": "Customer Information" },
      "index": { "min": 0, "cur": 0, "max": 1 },
      "headings": ["Set Loan Amount", "Know your Customer"]
    },
    "form": {
      "id": "F02",
      "mime_type": "text/html",
      "url": "https://<ngrok>/ondc/forms/loan-adjustment?transaction_id=...&submission_id=..."
    },
    "required": true
  }
}
```

---

## 7. Current Status / What Was Working When Context Was Saved

**Last confirmed working flow (as of 2026-04-29):**

```
Gateway Search  → ACK
on_search_1     → ACK
Form01_         → APPROVED ✅
select_1        → ACK
on_select_1     → ACK
select_2        → ACK     ← Flow reaching here and stopping with validation error
```

**Last known error:** `"order.items[0].xinput.form.multiple_submissions" is not allowed`
**Fix applied:** Removed `multiple_submissions` and `resubmit` fields from on_select payload.

**After that fix:** Not yet tested — reinstall happened before next test run.

---

## 8. Key Problems We Solved (Don't Reintroduce)

1. **No unsolicited on_status** — Bot was stuck after each form. Fixed by adding
   `sendOndcCallback(bap_uri, "on_status", ...)` calls inside each `POST /forms/*` handler.

2. **Form ID typo** — Code had `FO3` (letter O) instead of `F03` (zero). Fixed.

3. **KYC stage loop** — `/select` handler kept re-delivering F02 after KYC was done.
   Fixed in `ondcServices.js` by checking `KYC_SUBMITTED` stage explicitly.

4. **`multiple_submissions` field** — Pramaan rejects it. Removed from on_select.

5. **E-Mandate URL** — Instead of calling FatakPay's external URL (which requires
   production creds), we now serve our own local form:
   `${BPP_URI}/forms/emandate?transaction_id=...&submission_id=...`

---

## 9. How to Start the Server

```powershell
# In the friend_repo directory:
npm start

# In a separate terminal, run ngrok:
ngrok http 3000

# Update BPP_URI in .env with the new ngrok URL
# Then restart the server
```

---

## 10. What Needs to Be Done Next

1. **Verify select_2 → on_select_2 works** after removing `multiple_submissions` fix.
   Expected flow: `select_2 ACK → on_select_2 ACK → Form02 shows → APPROVED`

2. **Verify KYC (F03)** flow works: KYC form loads, submits, unsolicited on_status sent.

3. **Verify Bank Details (F04)** flow works via `/init` → `on_init` → bank-details form.

4. **Test E-Mandate (F05)** — local form at `/forms/emandate`, submits to
   `POST /forms/submit-emandate`, which sends unsolicited on_status with `EMANDATE_AUTHORIZED`.

5. **Implement /confirm handler** — Must return `on_confirm` with fulfillment state
   `DISBURSED` and order status `SANCTIONED` (based on reference repo pattern).

---

## 11. Database

PostgreSQL. Connection config in `.env`. Key tables:
- `transactions` — main state machine (transaction_id, current_stage, application_code, metadata)
- `submissions` — form data (submission_id, form_type, form_data)
- `offers` — loan offers
- `bank_details` — user bank account info
- `emandate` — e-mandate authorization records

---

## 12. Environment Variables (.env)

```
BPP_ID=<your BPP subscriber ID>
BPP_URI=<ngrok URL, e.g. https://xyz.ngrok-free.app/ondc>
BAP_URI=https://pramaan.ondc.org/beta/preprod/mock/buyer
DB_HOST=...
DB_PORT=5432
DB_NAME=...
DB_USER=...
DB_PASS=...
```

---


*Last updated: 2026-04-29 by AI assistant during Antigravity session 844bcad9*

## IMPORTANT: Code Replaced (2026-04-29 16:52 IST)

On 2026-04-29, we replaced `routes/pramaan_bpp.js` and `services/ondcServices.js` 
with the exact working code from the friend's repo:
**https://github.com/NothingADSR123/ONDC_management/tree/feature/fatakpay-callback-url**

Backups of the old files are at:
- `routes/pramaan_bpp.js.backup`
- `services/ondcServices.js.backup`

### Key differences from the friend's working code vs our broken version:
1. **Form IDs use `FO2`/`FO3` (letter O)** in on_select — NOT `F02`/`F03` (zero)
2. **on_select includes `resubmit: false` and `multiple_sumbissions: false`** (with the typo — Pramaan EXPECTS this exact spelling!)
3. **Select handler routes by `form_id`** (`FO2` → KYC, `FO3` → bank details) instead of `current_stage`
4. **KYC handler checks `MOCK_KYC=true` env var** for Pramaan testing (added to .env)
5. **F01 form does NOT send unsolicited on_status** (ours did, which may have confused the bot)
6. **`/init` routes by metadata flags** (`kyc_status: COMPLETED`, `emandate_status: COMPLETED`)

### .env additions for Pramaan testing:
```
MOCK_KYC=true
MOCK_EMANDATE=true 
MOCK_AGREEMENT=true
```
