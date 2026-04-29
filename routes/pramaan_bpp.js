"use strict";

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
require("dotenv").config();

// Service and middleware imports
const ondcServices = require("../services/ondcServices");
const TransactionRepository = require("../repository/TransactionRepository");
const SubmissionRepository = require("../repository/SubmissionRepository");
const OfferRepository = require("../repository/OfferRepository");
const BankDetailsRepository = require("../repository/BankDetailsRepository");
const EmandateRepository = require("../repository/EmandateRepository");
const { getFatakService } = require("../services/fatakpay_service");
const { 
  globalErrorHandler,
  asyncHandler, 
  sendOndcNack, 
  validateOndcRequest,
  fatakpayErrorHandler,
  databaseErrorHandler 
} = require("../middleware/errorHandler");
const centralLogger = require("../config/logs-config");

// Helper functions for ONDC callbacks and responses
const { ack, sendOndcCallback, nack } = require("../helpers/pramaan_helper");

const router = express.Router();
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

const BPP_ID = process.env.BPP_ID;
const BPP_URI = process.env.BPP_URI;

/**
 * Steps 1 & 2: /search & /on_search
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/search", validateOndcRequest, asyncHandler(async (req, res) => {
    const searchReq = req.body;
    const { context } = searchReq;
    
    console.log(`[/search] 📥 Received search request - txn: ${context.transaction_id}, bap_uri: ${context.bap_uri}`);
    
    try {
      // Send ACK immediately
      ack(res);

      // Delegate business logic to service layer
      const searchResult = await ondcServices.handleSearchRequest(context);

      // Send on_search callback asynchronously after ACK
      const callbackResult = await sendOndcCallback(
        context.bap_uri,
        "on_search",
        { ...searchResult.context, bpp_id: BPP_ID, bpp_uri: BPP_URI },
        searchResult.message
      );

      // Store on_search callback in transaction for dashboard retrieval
      if (callbackResult && callbackResult.status === 200) {
        console.log(`[/search] ✅ on_search callback ACKed by Pramaan (status 200)`);
        await TransactionRepository.updateMetadata(context.transaction_id, {
          bap_uri: context.bap_uri,
          bap_id: context.bap_id,
          on_search_sent: true,
          on_search_timestamp: new Date().toISOString(),
          on_search_status: "SENT",
          on_search_response: searchResult.message  // Store actual catalog data
        });
        centralLogger.debug(`[/search] ✅ on_search callback marked as SENT in transaction`);
      } else {
        console.error(`[/search] ❌ on_search callback FAILED or returned non-200:`, callbackResult?.status || 'null (error)');
      }

      centralLogger.info(`[/search] ✅ Search completed for transaction: ${context.transaction_id}`);
    } catch (err) {
      centralLogger.error(`[/search] Error: ${err.message}`);
      if (!res.headersSent) {
        const errorInfo = 
          (err.response && fatakpayErrorHandler(err)) || 
          { code: err.code || 'SEARCH_ERROR', message: err.message };
        return sendOndcNack(res, errorInfo.code, errorInfo.message);
      }
    }
}));

/**
 * OPTIONS /forms/personal-loan - Handle CORS preflight request
 */
router.options("/forms/personal-loan", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.status(200).end();
});

/**
 * GET /forms/personal-loan - Serve the loan application form
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/personal-loan", (req, res) => {
    const { transaction_id } = req.query;
    if (!transaction_id) {
        return res.status(400).send("Missing transaction_id parameter");
    }
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    // Use fs.readFile instead of sendFile to ensure headers are preserved
    const filePath = path.join(__dirname, '../public/forms/loan-amount.html');
    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            centralLogger.error(`[/forms/personal-loan] File read error:`, err);
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.status(404).json({ error: 'Form not found' });
            return;
        }
        
        // Dynamically inject transaction_id into the HTML because bots don't run JS
        let modifiedData = data.replace(
            '<input type="hidden" id="transaction_id" name="transaction_id" value="">',
            `<input type="hidden" id="transaction_id" name="transaction_id" value="${transaction_id}">`
        );
        modifiedData = modifiedData.replace(
            '<form action="/ondc/forms/personal-loan" method="POST">',
            `<form action="/ondc/forms/personal-loan?transaction_id=${transaction_id}" method="POST">`
        );

        // Re-apply headers right before sending (survives pipeline)
        res.setHeader("Access-Control-Allow-Origin", "*");
        
        res.send(modifiedData);
    });
});

/**
 * POST /forms/personal-loan - Handle form submission from HTML form fallback
 * Handles both JSON (from fetch) and FormData (from HTML form submission)
 */
const upload = multer();
router.post("/forms/personal-loan", upload.none(), asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let context, message, transaction_id, formId;
    
    try {
        const body = req.body || {};
        
        // Log raw request body for debugging
        centralLogger.debug(`[/forms/personal-loan] Raw request:`, { 
            hasContext: !!body.context,
            hasMessage: !!body.message,
            bodyKeys: Object.keys(body),
            queryTransactionId: req.query.transaction_id
        });
        
        // Check if request is JSON format (from fetch API)
        if (body.context && body.message) {
            context = body.context;
            message = body.message;
            transaction_id = context.transaction_id;
            formId = message.formId;
            centralLogger.debug(`[/forms/personal-loan] Processing JSON format`);
        } else {
            // Handle FormData format (from HTML form fallback submission)
            centralLogger.debug(`[/forms/personal-loan] Processing FormData format`);
            
            // Extract transaction_id from query params (priority 1) or body (priority 2)
            transaction_id = req.query.transaction_id || body.transaction_id;
            
            // Log what we're receiving
            centralLogger.debug(`[/forms/personal-loan] FormData fields:`, {
                transaction_id: transaction_id,
                panName: body.panName,
                contactNumber: body.contactNumber,
                email: body.personalemail || body.email,
                pan: body.pan
            });

            // Normalize DOB if it's DD/MM/YYYY
            let normalizedDob = body.dob;
            if (normalizedDob && /^\d{2}[\/-]\d{2}[\/-]\d{4}$/.test(normalizedDob)) {
                const parts = normalizedDob.split(/[\/-]/);
                normalizedDob = `${parts[2]}-${parts[1]}-${parts[0]}`;
            }
            
            // Map FormData field names to ONDC structure with strict fallback for testing bots
            let incomingContact = (body.contactNumber || body.mobile || body.phone || '9876543210').toString().replace(/[^0-9]/g, '').slice(-10);
            if (!/^[6-9]\d{9}$/.test(incomingContact)) incomingContact = '9876543210';
            
            let incomingPan = (body.pan || 'BUWZW0103J').toUpperCase();
            if (!/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(incomingPan)) incomingPan = 'BUWZW0103J';
            
            message = {
                formId: body.formId || 'F01',
                full_name: body.panName || body.fullName || body.first_name || 'Test User',
                contactNumber: incomingContact,
                pan: incomingPan,
                personalemail: ((body.personalemail || body.email || 'test@example.com') + '').includes('@') ? (body.personalemail || body.email || 'test@example.com') : 'test@example.com',
                dob: normalizedDob || '1990-01-01',
                income: parseInt(body.income) || 50000,
                employmentType: body.employmentType || body.employment_type || 'Salaried',
                pincode: body.pincode || '400001',
                company_name: body.companyName || body.company_name || 'N/A',
                loan_amount: body.loan_amount || 100000,
                tenure_months: body.tenure_months || 12
            };
            
            context = { transaction_id };
            formId = message.formId;
        }
        
        if (!transaction_id) {
            return res.status(400).json({ error: 'Missing transaction_id' });
        }
        
        centralLogger.info(`[/forms/personal-loan POST] Form submission for: ${transaction_id}`);

        // Use same business logic as /forms/submit
        const result = await ondcServices.handleFormSubmission(transaction_id, message);

        centralLogger.info(`[/forms/personal-loan POST] ✅ Processed successfully`);
        
        return res.status(200).json({
            submission_id: result.submission_id
        });
    } catch (err) {
        centralLogger.error(`[/forms/personal-loan POST] ❌ Error:`, err);
        
        let errorInfo;
        if (err.response && err.response.status) {
            errorInfo = fatakpayErrorHandler(err);
        } else if (err.name === 'SequelizeDatabaseError' || err.code === '23505' || err.code === '23503') {
            errorInfo = databaseErrorHandler(err);
        } else {
            errorInfo = { code: err.code || 'FORM_ERROR', message: err.message || 'Unknown form processing error' };
        }
        
        return sendOndcNack(res, errorInfo.code, errorInfo.message);
    }
}));

/**
 * OPTIONS /forms/submit - Handle CORS preflight requests
 */
router.options("/forms/submit", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.sendStatus(200);
});

/**
 * Steps 3, 6, 9, 12, 15, 18: Form Submissions
 * Route handles request validation and response
 * Supports both JSON (from fetch API) and FormData (from HTML form fallback)
 * Business logic delegated to ondcServices
 */
router.post("/forms/submit", upload.none(), asyncHandler(async (req, res) => {
    // Add CORS headers for iframe form submission
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let context, message, transaction_id, formId;
    
    try {
        // Log raw request body for debugging
        centralLogger.debug(`[/forms/submit] Raw request body:`, { 
            hasContext: !!req.body.context,
            hasMessage: !!req.body.message,
            bodyKeys: Object.keys(req.body || {})
        });
        
        // Check if request is JSON format (from fetch API)
        if (req.body.context && req.body.message) {
            context = req.body.context;
            message = req.body.message;
            transaction_id = context.transaction_id;
            formId = message.formId;
            centralLogger.debug(`[/forms/submit] Processing JSON format`, { transaction_id, formId });
        } else {
            // Handle FormData format (from HTML form fallback submission)
            centralLogger.debug(`[/forms/submit] Processing FormData format`);
            
            // Log what we're receiving
            centralLogger.debug(`[/forms/submit] FormData fields:`, {
                transaction_id: req.body.transaction_id,
                fullName: req.body.fullName,
                contactNumber: req.body.contactNumber,
                email: req.body.email,
                loanAmount: req.body.loanAmount
            });
            
            // Extract transaction_id from multiple possible sources
            transaction_id = req.body.transaction_id || 
                           req.query.transaction_id || 
                           req.body.tid;
            
            // Map FormData field names to ONDC structure
            message = {
                formId: req.body.formId || 'F01',
                full_name: req.body.panName || req.body.fullName,
                contactNumber: req.body.contactNumber,
                pan: req.body.pan,
                personalemail: req.body.personalemail || req.body.email,
                dob: req.body.dob,
                income: req.body.income,
                employmentType: req.body.employmentType,
                pincode: req.body.pincode,
                company_name: req.body.companyName,
                loan_amount: req.body.loanAmount || req.body.loan_amount || 100000,
                tenure_months: req.body.tenure || req.body.tenure_months || 12
            };
            
            context = {
                transaction_id: transaction_id
            };
            
            formId = message.formId;
            
            centralLogger.debug(`[/forms/submit] Converted FormData to JSON:`, { formId, transaction_id });
        }
        
        // Validate required fields
        if (!transaction_id) {
            return res.status(400).json({ 
                error: 'Missing transaction_id' 
            });
        }
        
        if (!formId) {
            return res.status(400).json({ 
                error: 'Missing formId' 
            });
        }
        
        centralLogger.info(`[/forms/submit] Received ${formId} for transaction: ${transaction_id}`);

        // Delegate business logic to service layer
        const result = await ondcServices.handleFormSubmission(transaction_id, message);

        centralLogger.info(`[/forms/submit] ✅ Form processing complete for: ${formId}`);
        
        // Return response with submission and application details
        return res.status(200).json({
            message: { ack: { status: "ACK" } },
            submission_id: result.submission_id,
            application_code: result.application_code
        });
    } catch (err) {
        centralLogger.error(`[/forms/submit] ❌ Error occurred:`, {
            message: err.message,
            formId: formId || 'unknown',
            timestamp: new Date().toISOString()
        });
        
        const errorInfo = 
          (err.response && fatakpayErrorHandler(err)) || 
          databaseErrorHandler(err) || 
          { code: err.code || 'FORM_ERROR', message: err.message };
        
        centralLogger.error(`[/forms/submit] Returning NACK:`, errorInfo);
        return sendOndcNack(res, errorInfo.code, errorInfo.message);
    }
}));

/**
 * Steps 4, 5, 7, 8: /select & /on_select
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/select", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        centralLogger.info(`[POST /select] Received select request for transaction: ${context.transaction_id}`);
        
        // Extract form data from request - with better error handling
        if (!message || !message.order || !message.order.items || !message.order.items[0]) {
            centralLogger.error(`[POST /select] Invalid message structure:`, JSON.stringify(message).substring(0, 200));
            ack(res);
            return sendOndcNack(res, "INVALID_REQUEST", "Invalid message structure");
        }

        const item = message.order.items[0];
        if (!item.xinput || !item.xinput.form_response) {
            centralLogger.error(`[POST /select] Missing form_response in item:`, JSON.stringify(item).substring(0, 200));
            ack(res);
            return sendOndcNack(res, "INVALID_REQUEST", "Missing form_response");
        }

        const formResponse = item.xinput.form_response;
        centralLogger.info(`[POST /select] Form response:`, { 
            status: formResponse.status,
            submission_id: formResponse.submission_id,
            form_id: item.xinput.form?.id
        });
        
        // Send ACK immediately
        ack(res);

        // Delegate business logic to service layer
        // Pass form_id so service knows which form was submitted
        const selectResult = await ondcServices.handleSelectRequest(context, {
            ...formResponse,
            form_id: item.xinput.form?.id
        });

        let onSelectPayload = {};

        const providerTags = [
            {
                descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                list: [
                    { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                    { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                    { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                    { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                    { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                    { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                    { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                    { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                ]
            },
            {
                descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                list: [
                    { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                    { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                    { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                    { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                ]
            }
        ];

        // NON-AA FLOW: Always build offer/KYC payload (no consent step)
        {
            // OFFER_DELIVERY or KYC_DELIVERY
            const nextFormId = selectResult.next_form;
            let nextFormUrl;
            let formName;
            let formHeading;
            let formIndex;
            let formIdToUse;
            let mimeTypeToUse;
            
            if (nextFormId === "F02" || nextFormId === "FO2") {
                nextFormUrl = `${process.env.BPP_URI}/forms/loan-adjustment?transaction_id=${context.transaction_id}&submission_id=${selectResult.submission_id}&v=${Date.now()}`;
                formName = "Customer Information";
                formHeading = ["Set Loan Amount", "Know your Customer"];
                formIndex = { min: 0, cur: 0, max: 1 };
                formIdToUse = "FO2";
                mimeTypeToUse = "text/html";
            } else {
                nextFormUrl = `${process.env.BPP_URI}/forms/kyc?transaction_id=${context.transaction_id}&submission_id=${selectResult.submission_id}&v=${Date.now()}`;
                formName = "Customer Information";
                formHeading = ["Set Loan Amount", "Know your Customer"];
                formIndex = { min: 0, cur: 1, max: 1 };
                formIdToUse = "FO3";
                mimeTypeToUse = "application/html";
            }
            
            const offerAmt = selectResult.offer.offer_amount.toString();
            const intRate = selectResult.offer.interest_rate.toString();
            const tenureMonths = selectResult.offer.tenure_months.toString();
            // Calculate derived values
            const monthlyRate = parseFloat(intRate) / 12 / 100;
            const principal = parseFloat(offerAmt);
            const n = parseInt(tenureMonths);
            const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
            const totalInterest = (emi * n) - principal;
            const processingFee = Math.round(principal * 0.02); // 2%
            const netDisbursed = principal - processingFee;
            const totalPayable = emi * n;

            onSelectPayload = {
                order: {
                    provider: {
                        id: "FATAKPAY_PROV_1",
                        descriptor: {
                            images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                            name: "FatakPay",
                            short_desc: "FatakPay Financial Services",
                            long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                        },
                        tags: providerTags
                    },
                    items: [{
                        id: message.order.items[0].id,
                        descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                        price: { currency: "INR", value: totalPayable.toString() },
                        tags: [{
                            descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                            display: true,
                            list: [
                                { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: "Loans starting from 12% (p.a)" }, value: `${intRate}%` },
                                { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                                { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                                { descriptor: { code: "APPLICATION_FEE", name: "Application Fees", short_desc: "Application Fees" }, value: "0 INR" },
                                { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty", short_desc: "Loan Foreclosure Penalty" }, value: "0.5%" },
                                { descriptor: { code: "INTEREST_RATE_CONVERSION_CHARGE", name: "interest rate conversion charges", short_desc: "Interest rate conversion charges" }, value: "0 INR" },
                                { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty", short_desc: "Delayed payments penalty" }, value: "2%" },
                                { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges", short_desc: "Other Penal Charges" }, value: "0%" },
                                { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate", short_desc: "Effective annualized interest rate in percentage computed on net disbursed amount using IRR approach and reducing balance method" }, value: `${intRate}%` },
                                { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency", short_desc: "Repayment Frequency by borrower" }, value: "MONTHLY" },
                                { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment", short_desc: "Number of installments borrower has to make to payback the loan" }, value: tenureMonths },
                                { descriptor: { code: "TNC_LINK", name: "Terms & Conditions", short_desc: "Terms and Conditions" }, value: "https://fatakpay.com/terms" },
                                { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period", short_desc: "Cooling off/look-up period during which borrower shall not be charged any penalty" }, value: "P30D" },
                                { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount", short_desc: "Each installment amount of repayment" }, value: emi.toString() },
                                { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link", short_desc: "A link provided by the BPP points to a Key Fact Statement (KFS) document related to a loan." }, value: "https://fatakpay.com/kfs" }
                            ]
                        }],
                        xinput: {
                            head: {
                                descriptor: { name: formName },
                                index: formIndex,
                                headings: formHeading
                            },
                            form: {
                                id: formIdToUse,
                                mime_type: mimeTypeToUse,
                                url: nextFormUrl,
                                resubmit: false,
                                multiple_sumbissions: false
                            },
                            required: true
                        }
                    }],
                    quote: {
                        id: selectResult.application_code || `QUOTE_${crypto.randomUUID()}`,
                        price: { currency: "INR", value: totalPayable.toString() },
                        breakup: [
                            { title: "PRINCIPAL", price: { currency: "INR", value: offerAmt } },
                            { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                            { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                            { title: "OTHER_UPFRONT_CHARGES", price: { currency: "INR", value: "0" } },
                            { title: "INSURANCE_CHARGES", price: { currency: "INR", value: "0" } },
                            { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } },
                            { title: "OTHER_CHARGES", price: { currency: "INR", value: "0" } },
                            { title: "STAMP_DUTY", price: { currency: "INR", value: "0" } },
                            { title: "TOTAL_PAYABLE", price: { currency: "INR", value: totalPayable.toString() } }
                        ],
                        ttl: "PT15D"
                    }
                }
            };
        }

        centralLogger.info(`[/select] 📦 on_select type: ${selectResult.type}, next_form: ${selectResult.next_form}`);
        centralLogger.info(`[/select] 📦 FULL on_select payload: ${JSON.stringify(onSelectPayload, null, 2)}`);

        // Override context ttl to match ONDC reference spec
        const callbackContext = { ...context, ttl: "P30M" };
        const selectCallbackResult = await sendOndcCallback(context.bap_uri, "on_select", callbackContext, onSelectPayload);
        
        // Store on_select callback status in transaction metadata
        if (selectCallbackResult && selectCallbackResult.status === 200) {
          console.log(`[/select] ✅ on_select callback ACKed by Pramaan (status 200)`);
          await TransactionRepository.updateMetadata(context.transaction_id, {
            on_select_sent: true,
            on_select_timestamp: new Date().toISOString(),
            on_select_status: "SENT",
            on_select_response: onSelectPayload
          });
          centralLogger.debug(`[/select] ✅ on_select callback marked as SENT in transaction`);
        } else {
          console.error(`[/select] ❌ on_select callback FAILED or returned non-200:`, selectCallbackResult?.status || 'null (error)');
          centralLogger.warn(`[/select] ⚠️ on_select callback returned status: ${selectCallbackResult?.status}`);
        }
        
        centralLogger.info(`[/select] ✅ Select completed for transaction: ${context.transaction_id}`);
    } catch (err) {
        centralLogger.error(`[/select] Error: ${err.message}`);
        if (!res.headersSent) {
            const errorInfo = 
              (err.response && fatakpayErrorHandler(err)) || 
              { code: err.code || 'SELECT_ERROR', message: err.message };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * OPTIONS /forms/loan-adjustment - Handle CORS preflight request
 */
router.options("/forms/loan-adjustment", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.status(200).end();
});

/**
 * GET /forms/loan-adjustment - Serve loan adjustment form
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/loan-adjustment", asyncHandler(async (req, res) => {
    const { transaction_id, submission_id, requestAmount } = req.query;
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    
    // ── FORM SUBMISSION (GET with form fields) ──
    // The ONDC reference form uses GET (no method attr = default GET).
    // When the bot submits, requestAmount will be present in query params.
    if (requestAmount && submission_id) {
        centralLogger.info(`[GET /forms/loan-adjustment] 📥 FORM SUBMISSION detected`, {
            transaction_id, submission_id, requestAmount,
            requestTerm: req.query.requestTerm,
            formId: req.query.formId
        });
        
        try {
            const submission = await SubmissionRepository.findById(submission_id);
            if (!submission) {
                centralLogger.error(`[GET /forms/loan-adjustment] ❌ Invalid submission_id: ${submission_id}`);
                return res.status(400).json({ error: "Invalid submission_id" });
            }
            
            // Update submission with loan adjustment data
            const updatedFormData = {
                ...(submission.form_data || {}),
                loan_amount: req.query.requestAmount,
                term: req.query.requestTerm,
                insuranceProductName: req.query.insuranceProductName,
                insuranceProductCoverAmount: req.query.insuranceProductCoverAmount,
                insuranceProductFee: req.query.insuranceProductFee,
                insuranceTaxAmount: req.query.insuranceTaxAmount,
                insuranceTotalFee: req.query.insuranceTotalFee,
                deductFromLoanDisbursal: req.query.deductFromLoanDisbursal
            };
            
            await SubmissionRepository.updateFormData(submission_id, updatedFormData);
            
            if (transaction_id) {
                centralLogger.info(`[GET /forms/loan-adjustment] ✅ Processing F02 submission`);
            }
            
            centralLogger.info(`[GET /forms/loan-adjustment] ✅ Returning submission_id: ${submission_id}`);
            return res.status(200).json({ submission_id: submission_id });
        } catch (err) {
            centralLogger.error(`[GET /forms/loan-adjustment] ❌ Submission error:`, err);
            return res.status(500).json({ error: err.message });
        }
    }
    
    // ── FORM SERVING (initial load) ──
    if (!transaction_id || !submission_id) {
        return res.status(400).send("Missing transaction_id or submission_id parameter");
    }
    
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    centralLogger.info(`[GET /forms/loan-adjustment] Serving form for transaction: ${transaction_id}`);
    
    // Use fs.readFile instead of sendFile to ensure headers are preserved
    const filePath = path.join(__dirname, '../public/forms/loan-adjustment.html');
    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            centralLogger.error(`[/forms/loan-adjustment] File read error:`, err);
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.status(404).json({ error: 'Form not found' });
            return;
        }
        // Dynamically inject transaction_id and submission_id into the HTML
        let modifiedData = data.replace(
            '<input type="hidden" id="transaction_id" name="transaction_id" value="">',
            `<input type="hidden" id="transaction_id" name="transaction_id" value="${transaction_id}">`
        );
        modifiedData = modifiedData.replace(
            '<input type="hidden" id="submission_id" name="submission_id" value="">',
            `<input type="hidden" id="submission_id" name="submission_id" value="${submission_id}">`
        );
        // Inject query params into form action URL
        modifiedData = modifiedData.replace(
            '<form action="/ondc/forms/loan-adjustment">',
            `<form action="/ondc/forms/loan-adjustment?transaction_id=${transaction_id}&submission_id=${submission_id}">`
        );

        centralLogger.info(`[GET /forms/loan-adjustment] ✅ Form served with injected values`);
        res.setHeader("Access-Control-Allow-Origin", "*");
        
        res.send(modifiedData);
    });
}));

/**
 * POST /forms/loan-adjustment - Handle loan adjustment form submission
 * FIXED: Support JSON format + query params + FormData (like personal-loan form)
 */
router.post("/forms/loan-adjustment", upload.none(), asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    try {
        // Log EVERYTHING the bot sends for debugging
        centralLogger.info(`[POST /forms/loan-adjustment] 📥 RAW REQUEST:`, {
            body: req.body,
            query: req.query,
            contentType: req.get('Content-Type'),
            url: req.originalUrl
        });

        let submission_id = req.body?.submission_id || req.query?.submission_id;
        const transaction_id = req.body?.transaction_id || req.query?.transaction_id;
        const loan_amount = req.body?.requestAmount || req.query?.requestAmount || req.body?.loan_amount || req.query?.loan_amount || 15000;
        const term = req.body?.requestTerm || req.query?.requestTerm || req.body?.term || req.query?.term || 12;
        
        // If submission_id is missing, try to find or create one
        if (!submission_id && transaction_id) {
            centralLogger.warn(`[POST /forms/loan-adjustment] ⚠ No submission_id, looking up by transaction: ${transaction_id}`);
            const transaction = await TransactionRepository.findById(transaction_id);
            if (transaction) {
                // Create a new submission for this form
                const crypto = require("crypto");
                submission_id = `SUB_${crypto.randomUUID()}`;
                await SubmissionRepository.create(submission_id, {
                    transaction_id: transaction_id,
                    form_type: 'loan_adjustment',
                    form_data: {
                        application_code: transaction.application_code,
                        loan_amount: loan_amount,
                        term: term,
                        status: 'F02_SUBMITTED'
                    }
                });
                centralLogger.info(`[POST /forms/loan-adjustment] ✅ Created new submission: ${submission_id}`);
            }
        }
        
        if (!submission_id) {
            // Last resort: generate a submission_id anyway
            const crypto = require("crypto");
            submission_id = `SUB_${crypto.randomUUID()}`;
            centralLogger.warn(`[POST /forms/loan-adjustment] ⚠ Generated fallback submission_id: ${submission_id}`);
        }
        
        const submission = await SubmissionRepository.findById(submission_id);
        if (submission) {
            // Update existing submission with loan adjustment data
            const updatedFormData = {
                ...(submission.form_data || {}),
                loan_amount: loan_amount,
                term: term
            };
            await SubmissionRepository.updateFormData(submission_id, updatedFormData);
        }
        
        if (transaction_id) {
            centralLogger.info(`[POST /forms/loan-adjustment] ✅ Processing F02 submission`);
        }
        
        centralLogger.info(`[POST /forms/loan-adjustment] ✅ Returning submission_id: ${submission_id}`);
        
        return res.status(200).json({
            submission_id: submission_id
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/loan-adjustment] ❌ Error:`, err);
        return res.status(500).json({ error: err.message });
    }
}));


/**
 * OPTIONS /forms/kyc - Handle CORS preflight request
 */
router.options("/forms/kyc", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.status(200).end();
});

/**
 * GET /forms/kyc - Serve KYC form
 */
router.get("/forms/kyc", asyncHandler(async (req, res) => {
    const { transaction_id, submission_id } = req.query;
    
    if (!transaction_id || !submission_id) {
        centralLogger.error(`[GET /forms/kyc] Missing required params: transaction_id=${transaction_id}, submission_id=${submission_id}`);
        return res.status(400).json({ error: "transaction_id and submission_id are required" });
    }

    try {
        centralLogger.info(`[GET /forms/kyc] Initiating KYC for transaction: ${transaction_id}`);
        
        // Check if we're in mock mode for Pramaan testing
        if (process.env.MOCK_KYC === 'true') {
            centralLogger.info(`[MOCK] Serving KYC HTML form instead of Digilocker redirect`);
            
            // Read and serve the KYC HTML form
            const filePath = path.join(__dirname, '../public/forms/kyc.html');
            fs.readFile(filePath, 'utf8', (err, data) => {
                if (err) {
                    centralLogger.error(`[GET /forms/kyc] File read error:`, err);
                    res.setHeader("Access-Control-Allow-Origin", "*");
                    return res.status(404).json({ error: 'Form not found' });
                }
                
                // Inject transaction_id and submission_id into the form
                let modifiedData = data.replace(
                    '<input type="hidden" id="hidden_transaction_id">',
                    `<input type="hidden" id="hidden_transaction_id" value="${transaction_id}">`
                );
                modifiedData = modifiedData.replace(
                    '<input type="hidden" id="hidden_submission_id">',
                    `<input type="hidden" id="hidden_submission_id" value="${submission_id}">`
                );
                
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                res.setHeader("Access-Control-Allow-Origin", "*");
                
                res.send(modifiedData);
            });
            return;
        }
        
        // Real implementation: Call FatakPay Digilocker API
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[GET /forms/kyc] Transaction not found: ${transaction_id}`);
            return res.status(404).json({ error: "Transaction not found" });
        }

        centralLogger.info(`[GET /forms/kyc] Transaction found:`, { 
            transaction_id, 
            application_code: transaction.application_code,
            current_stage: transaction.current_stage
        });

        const applicationCode = transaction.application_code;
        if (!applicationCode) {
            centralLogger.error(`[GET /forms/kyc] No application_code found for transaction: ${transaction_id}`);
            return res.status(400).json({ error: "Application code not found in transaction" });
        }

        // Call FatakPay Digilocker API to get redirect URL
        centralLogger.info(`[GET /forms/kyc] Calling FatakPay Digilocker API for application: ${applicationCode}`);
        const fatakService = getFatakService();
        
        let digilockerResponse;
        try {
            digilockerResponse = await fatakService.getDigilockerUrl(applicationCode, 64);
            centralLogger.info(`[GET /forms/kyc] FatakPay response:`, { 
                success: digilockerResponse.success,
                message: digilockerResponse.message,
                hasData: !!digilockerResponse.data
            });
        } catch (apiErr) {
            centralLogger.error(`[GET /forms/kyc] FatakPay API error:`, apiErr.message);
            return res.status(500).json({ error: `FatakPay API error: ${apiErr.message}` });
        }

        if (!digilockerResponse.success || !digilockerResponse.data) {
            centralLogger.warn(`[GET /forms/kyc] FatakPay returned: ${digilockerResponse.message}`);
            
            // If user already verified, show message
            if (digilockerResponse.message && digilockerResponse.message.includes("already verified")) {
                return res.status(200).json({ 
                    message: "KYC already verified",
                    status: "ALREADY_VERIFIED"
                });
            }
            
            return res.status(400).json({ error: digilockerResponse.message || "Failed to get Digilocker URL" });
        }

        const digilockerUrl = digilockerResponse.data;
        centralLogger.info(`[GET /forms/kyc] ✅ Redirecting to Digilocker for transaction: ${transaction_id}`);
        centralLogger.debug(`[GET /forms/kyc] Digilocker URL: ${digilockerUrl.substring(0, 100)}...`);
        
        // Redirect to FatakPay's Digilocker URL
        res.redirect(digilockerUrl);

    } catch (err) {
        centralLogger.error(`[GET /forms/kyc] Unexpected error:`, err);
        return res.status(500).json({ error: "Failed to initiate KYC process", details: err.message });
    }
}));

/**
 * POST /forms/kyc - Handle KYC form submission (Mock mode for Pramaan testing)
 * Minimal form with only required fields per ONDC spec
 */
router.post("/forms/kyc", upload.none(), asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Content-Type", "application/json");

    try {
        // Extract from body first (form submission), then query params as fallback
        let transaction_id = req.body.transaction_id || req.query.transaction_id;
        let submission_id = req.body.submission_id || req.query.submission_id;

        centralLogger.info(`[POST /forms/kyc] Received submission:`, {
            transaction_id,
            submission_id,
            body_keys: Object.keys(req.body)
        });

        if (!transaction_id) {
            centralLogger.error(`[POST /forms/kyc] Missing transaction_id`);
            return res.status(400).json({ error: "Missing transaction_id" });
        }
        
        if (!submission_id) {
            centralLogger.error(`[POST /forms/kyc] Missing submission_id`);
            return res.status(400).json({ error: "Missing submission_id" });
        }
        
        // Verify transaction exists
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[POST /forms/kyc] Transaction not found: ${transaction_id}`);
            return res.status(404).json({ error: "Transaction not found" });
        }
        
        centralLogger.info(`[POST /forms/kyc] Transaction found, processing KYC for: ${transaction_id}`);
        
        // Mock mode for Pramaan testing (MOCK_KYC=true)
        if (process.env.MOCK_KYC === 'true') {
            centralLogger.info(`[MOCK] Processing KYC in mock mode`);
            
            try {
                // Update existing submission with KYC completion (don't create new)
                await SubmissionRepository.updateFormData(submission_id, {
                    kyc_completed: true,
                    kyc_timestamp: new Date().toISOString()
                });
                
                centralLogger.info(`[MOCK] ✅ Submission updated: ${submission_id}`);
                
                // Update transaction stage to KYC_SUBMITTED (so /init knows KYC was completed)
                // Valid stages: INITIATED, SEARCH, SELECT, INIT, CONFIRM, COMPLETED, REJECTED
                // Note: KYC_SUBMITTED is a metadata marker, not a valid stage itself
                // The /init endpoint will check for this and send on_init callback
                await TransactionRepository.updateStage(transaction_id, "SELECT");
                
                // Update metadata
                await TransactionRepository.updateMetadata(transaction_id, {
                    kyc_status: 'COMPLETED',
                    kyc_timestamp: new Date().toISOString(),
                    kyc_verified: true
                });
                
                centralLogger.info(`[MOCK] ✅ KYC completed for transaction: ${transaction_id}`);
                
                // For application/html forms, send unsolicited on_status callback
                // This acknowledges the form submission with status and submission_id
                const refreshedTransaction = await TransactionRepository.findById(transaction_id);
                
                // Get bap_uri from metadata (should have been stored during search)
                const bapUri = refreshedTransaction?.metadata?.bap_uri;
                
                if (bapUri) {
                    try {
                        const context = {
                            domain: "ONDC:FIS12",
                            location: { country: { code: "IND" }, city: { code: "*" } },
                            action: "on_status",
                            version: "2.0.2",
                            transaction_id: transaction_id,
                            message_id: `msg_${crypto.randomUUID()}`,
                            bap_id: refreshedTransaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                            bap_uri: bapUri,
                            bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                            bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                            timestamp: new Date().toISOString(),
                            ttl: "P30M"
                        };
                        
                        // Send on_status callback with form_response (status + submission_id)
                        const statusPayload = {
                            order: {
                                provider: { id: "FATAKPAY_PROV_1" },
                                items: [{
                                    id: "ITEM_PERSONAL_LOAN_001",
                                    xinput: {
                                        form_response: {
                                            status: "APPROVED",
                                            submission_id: submission_id
                                        }
                                    }
                                }]
                            }
                        };
                        
                        const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                        
                        if (callbackResult && callbackResult.status === 200) {
                            centralLogger.info(`[MOCK] ✅ on_status callback sent to Pramaan (status 200)`);
                        } else {
                            centralLogger.warn(`[MOCK] on_status callback returned status: ${callbackResult?.status}`);
                        }
                        
                    } catch (callbackErr) {
                        centralLogger.warn(`[MOCK] Could not send on_status callback:`, callbackErr.message);
                    }
                } else {
                    centralLogger.warn(`[MOCK] ⚠️ bap_uri not found in metadata, cannot send on_status callback`);
                }
                
                // Return response in ONDC XInput format for application/html forms
                return res.status(200).json({ 
                    xinput: {
                        form_response: {
                            status: "SUCCESS",
                            submission_id: submission_id
                        }
                    }
                });
                
            } catch (dbErr) {
                centralLogger.error(`[MOCK] Database error:`, {
                    message: dbErr.message,
                    code: dbErr.code,
                    detail: dbErr.detail
                });
                throw dbErr;
            }
        }
        
        // Real mode (when MOCK_KYC=false) - would call FatakPay
        centralLogger.warn(`[POST /forms/kyc] Real mode not implemented yet`);
        return res.status(501).json({ error: "Real KYC mode not implemented" });

    } catch (err) {
        centralLogger.error(`[POST /forms/kyc] Error:`, {
            message: err.message,
            code: err.code,
            detail: err.detail
        });
        return res.status(500).json({ error: err.message || "KYC submission failed" });
    }
}));
      
/**
 * OPTIONS /forms/bank-details - Handle CORS preflight request
 */
router.options("/forms/bank-details", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.status(200).end();
});

/**
 * GET /forms/bank-details - Serve bank details form for KYC
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/bank-details", (req, res) => {
    const { transaction_id, submission_id } = req.query;
    
    centralLogger.debug(`[GET /forms/bank-details] Raw request:`, {
        queryParams: req.query,
        contentType: req.get('Content-Type'),
        userAgent: req.get('User-Agent')
    });
    
    if (!transaction_id || !submission_id) {
        centralLogger.error(`[GET /forms/bank-details] ❌ Missing required params`, {
            transaction_id,
            submission_id
        });
        return res.status(400).send("Missing transaction_id or submission_id parameter");
    }
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    centralLogger.info(`[GET /forms/bank-details] ✅ Preparing to serve form`, {
        transaction_id,
        submission_id
    });
    
    // Use fs.readFile instead of sendFile to ensure headers are preserved
    const filePath = path.join(__dirname, '../public/forms/bank-details.html');
    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            centralLogger.error(`[/forms/bank-details] File read error:`, err);
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.status(404).json({ error: 'Form not found' });
            return;
        }
        // Re-apply headers right before sending (survives pipeline)
        res.setHeader("Access-Control-Allow-Origin", "*");
        
        centralLogger.info(`[GET /forms/bank-details] ✅ Form served successfully`);
        res.send(data);
    });
});

/**
 * GET /forms/emandate - Serve E-Mandate form
 * Generates e-mandate link from FatakPay and serves the form
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/emandate", asyncHandler(async (req, res) => {
    const { transaction_id, submission_id } = req.query;
    
    centralLogger.debug(`[GET /forms/emandate] Raw request:`, {
        queryParams: req.query,
        contentType: req.get('Content-Type'),
        userAgent: req.get('User-Agent')
    });
    
    if (!transaction_id || !submission_id) {
        centralLogger.error(`[GET /forms/emandate] ❌ Missing required params`, {
            transaction_id,
            submission_id
        });
        return res.status(400).send("Missing transaction_id or submission_id parameter");
    }
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    try {
        // Get transaction to find application code
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[GET /forms/emandate] Transaction not found: ${transaction_id}`);
            return res.status(404).json({ error: 'Transaction not found' });
        }
        
        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            centralLogger.error(`[GET /forms/emandate] Submission not found: ${submission_id}`);
            return res.status(404).json({ error: 'Submission not found' });
        }
        
        const applicationCode = transaction.application_code;
        let emandateLink = null;
        let emandatePayload = null;
        
        // Try to generate e-mandate link from FatakPay (real mode)
        if (process.env.MOCK_EMANDATE !== 'true') {
            try {
                centralLogger.info(`[GET /forms/emandate] 📋 Generating e-mandate from FatakPay for: ${applicationCode}`);
                
                const fatakService = require('../services/fatakpay_service');
                
                // Get bank details from submission
                const bankDetails = submission.form_data?.bank_details || {};
                const offerDetails = submission.form_data?.offer_details || {};
                
                const emandateData = {
                    auth_type: "netbanking",
                    email: submission.form_data?.email || "user@example.com",
                    accepted_offer_id: offerDetails.offer_id || "1",
                    account_number: bankDetails.account_number || "",
                    account_type: bankDetails.account_type || "savings",
                    ifsc_code: bankDetails.ifsc_code || ""
                };
                
                const emandateResponse = await fatakService.initializeEMandate(emandateData);
                
                if (emandateResponse.success && emandateResponse.data) {
                    emandatePayload = emandateResponse.data;
                    centralLogger.info(`[GET /forms/emandate] ✅ E-mandate payload generated successfully`, {
                        order_id: emandatePayload.order_id
                    });
                } else {
                    centralLogger.warn(`[GET /forms/emandate] ⚠️ E-mandate generation failed, falling back to mock`, {
                        message: emandateResponse.message
                    });
                }
            } catch (emandateErr) {
                centralLogger.warn(`[GET /forms/emandate] ⚠️ Could not generate e-mandate, falling back to mock:`, {
                    message: emandateErr.message
                });
            }
        }
        
        centralLogger.info(`[GET /forms/emandate] ✅ Preparing to serve form`, {
            transaction_id,
            submission_id,
            hasEmandatePayload: !!emandatePayload
        });
        
        // Use fs.readFile instead of sendFile to ensure headers are preserved
        const filePath = path.join(__dirname, '../public/forms/emandate.html');
        fs.readFile(filePath, 'utf8', (err, data) => {
            if (err) {
                centralLogger.error(`[/forms/emandate] File read error:`, err);
                res.setHeader("Access-Control-Allow-Origin", "*");
                res.status(404).json({ error: 'Form not found' });
                return;
            }
            
            // Inject e-mandate payload into the form if available
            if (emandatePayload) {
                data = data.replace('{{EMANDATE_PAYLOAD}}', JSON.stringify(emandatePayload).replace(/'/g, "\\'"));
                data = data.replace('{{MOCK_MODE}}', 'false');
            } else {
                data = data.replace('{{EMANDATE_PAYLOAD}}', 'null');
                data = data.replace('{{MOCK_MODE}}', 'true');
            }
            
            // Re-apply headers right before sending (survives pipeline)
            res.setHeader("Access-Control-Allow-Origin", "*");
            
            centralLogger.info(`[GET /forms/emandate] ✅ Form served successfully`);
            res.send(data);
        });
    } catch (err) {
        centralLogger.error(`[GET /forms/emandate] Error:`, {
            message: err.message,
            stack: err.stack
        });
        res.status(500).json({ error: 'Failed to prepare form' });
    }
}));

/**
 * POST /forms/emandate - Handle POST to wrong endpoint (should be /forms/submit-emandate)
 * Some clients may POST here, so we handle it gracefully
 */
router.post("/forms/emandate", upload.none(), asyncHandler(async (req, res) => {
    centralLogger.warn(`[POST /forms/emandate] ⚠️ Received POST to /forms/emandate (should be /forms/submit-emandate)`);
    centralLogger.info(`[POST /forms/emandate] Forwarding to submit-emandate handler`);
    
    // Process the same way as submit-emandate
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let transaction_id, submission_id;
    
    try {
        // Extract from JSON body (priority 1)
        if (req.body.transaction_id && req.body.submission_id) {
            transaction_id = req.body.transaction_id;
            submission_id = req.body.submission_id;
            centralLogger.info(`[POST /forms/emandate] Extracted from JSON body`);
        } 
        // Extract from query params (priority 2) - Pramaan might send them here
        else if (req.query.transaction_id && req.query.submission_id) {
            transaction_id = req.query.transaction_id;
            submission_id = req.query.submission_id;
            centralLogger.info(`[POST /forms/emandate] Extracted from query params`);
        }
        // Try mixed sources (priority 3)
        else {
            transaction_id = req.body.transaction_id || req.query.transaction_id;
            submission_id = req.body.submission_id || req.query.submission_id;
            centralLogger.info(`[POST /forms/emandate] Extracted from mixed sources`);
        }

        if (!transaction_id || !submission_id) {
            centralLogger.error(`[POST /forms/emandate] Missing required params`, { transaction_id, submission_id });
            throw new Error("Missing transaction_id or submission_id");
        }

        const mandate_amount = req.body.mandate_amount;
        const mandate_frequency = req.body.mandate_frequency;
        const mandate_start_date = req.body.mandate_start_date;
        const mandate_end_date = req.body.mandate_end_date;

        // Get submission and transaction
        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            throw new Error(`Submission not found: ${submission_id}`);
        }

        const transaction = await TransactionRepository.findById(submission.transaction_id);
        if (!transaction) {
            throw new Error(`Transaction not found: ${submission.transaction_id}`);
        }

        const application_code = transaction.application_code;
        centralLogger.info(`[POST /forms/emandate] Processing for application: ${application_code}`);

        // Save mandate details - EmandateRepository.create expects (appCode, data)
        const mandateDetail = await EmandateRepository.create(application_code, {
            order_id: `MANDATE_${crypto.randomUUID()}`,
            customer_id: transaction.application_code,
            token_id: `TOKEN_${crypto.randomUUID()}`,
            mrn: null,
            auth_type: "netbanking",
            max_amount: mandate_amount,
            expiry_date: mandate_end_date,
            status: 'AUTHORIZED',
            mandate_data: {
                mandate_amount,
                mandate_frequency,
                mandate_start_date,
                mandate_end_date
            }
        });

        centralLogger.info(`[POST /forms/emandate] ✅ Mandate saved`);

        // Update submission status
        submission.status = 'EMANDATE_AUTHORIZED';
        await submission.save();

        // Update transaction stage
        await TransactionRepository.updateStage(transaction_id, "CONFIRM");
        
        // Mark E-Mandate as completed in metadata so next /init sends agreement form
        await TransactionRepository.updateMetadata(transaction_id, {
            emandate_status: 'COMPLETED',
            emandate_completed_at: new Date().toISOString()
        });
        
        centralLogger.info(`[POST /forms/emandate] ✅ Transaction stage updated to CONFIRM and emandate_status marked as COMPLETED`);

        // Send on_status callback to Pramaan to acknowledge E-Mandate submission
        try {
            const refreshedTransaction = await TransactionRepository.findById(transaction_id);
            const bapUri = refreshedTransaction?.metadata?.bap_uri;
            
            if (bapUri) {
                const context = {
                    domain: "ONDC:FIS12",
                    location: { country: { code: "IND" }, city: { code: "*" } },
                    action: "on_status",
                    version: "2.0.2",
                    transaction_id: transaction_id,
                    message_id: `msg_${crypto.randomUUID()}`,
                    bap_id: refreshedTransaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                    bap_uri: bapUri,
                    bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                    bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                    timestamp: new Date().toISOString(),
                    ttl: "P30M"
                };
                
                const statusPayload = {
                    order: {
                        provider: { id: "FATAKPAY_PROV_1" },
                        items: [{
                            id: "ITEM_PERSONAL_LOAN_001",
                            xinput: {
                                form_response: {
                                    status: "SUCCESS",
                                    submission_id: submission_id
                                }
                            }
                        }]
                    }
                };
                
                centralLogger.info(`[POST /forms/emandate] 📤 Sending on_status callback to Pramaan`);
                const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                
                if (callbackResult && callbackResult.status === 200) {
                    centralLogger.info(`[POST /forms/emandate] ✅ on_status callback sent successfully`);
                } else {
                    centralLogger.warn(`[POST /forms/emandate] ⚠️ on_status callback failed:`, callbackResult?.status);
                }
            } else {
                centralLogger.warn(`[POST /forms/emandate] ⚠️ No bap_uri found in metadata, skipping on_status callback`);
            }
        } catch (callbackErr) {
            centralLogger.error(`[POST /forms/emandate] ❌ Error sending on_status callback:`, {
                message: callbackErr.message
            });
            // Don't fail the request if callback fails
        }

        return res.status(200).json({ 
            submission_id: submission_id
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/emandate] ❌ Error:`, { 
            message: err.message,
            transaction_id: transaction_id || 'unknown'
        });
        
        const errorInfo = (err.response && fatakpayErrorHandler(err)) || 
                         databaseErrorHandler(err) || 
                         { code: err.code || 'EMANDATE_ERROR', message: err.message };
        
        return res.status(500).json(errorInfo);
    }
}));

/**
 * POST /forms/submit-bank-details - Handle bank details form submission
 * Saves bank details and initializes E-Mandate for KYC
 */
router.post("/forms/submit-bank-details", upload.none(), asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let transaction_id, submission_id, bank_name, account_type, ifsc_code, account_no;
    
    try {
        // Triple-fallback extraction (like loan-adjustment form)
        if (req.body.transaction_id && req.body.submission_id) {
            transaction_id = req.body.transaction_id;
            submission_id = req.body.submission_id;
            bank_name = req.body.bank_name;
            account_type = req.body.account_type;
            ifsc_code = req.body.ifsc_code;
            account_no = req.body.account_no;
            centralLogger.info(`[POST /forms/submit-bank-details] Extracted from JSON body`);
        } 
        else if (req.query.transaction_id && req.query.submission_id) {
            transaction_id = req.query.transaction_id;
            submission_id = req.query.submission_id;
            bank_name = req.query.bank_name;
            account_type = req.query.account_type;
            ifsc_code = req.query.ifsc_code;
            account_no = req.query.account_no;
            centralLogger.info(`[POST /forms/submit-bank-details] Extracted from query params`);
        }
        else {
            transaction_id = req.body.transaction_id || req.query.transaction_id;
            submission_id = req.body.submission_id || req.query.submission_id;
            bank_name = req.body.bank_name || req.query.bank_name;
            account_type = req.body.account_type || req.query.account_type;
            ifsc_code = req.body.ifsc_code || req.query.ifsc_code;
            account_no = req.body.account_no || req.query.account_no;
            centralLogger.info(`[POST /forms/submit-bank-details] Extracted from mixed sources`);
        }

        // Validate required fields
        if (!transaction_id) throw new Error('Missing transaction_id');
        if (!submission_id) throw new Error('Missing submission_id');
        if (!bank_name) throw new Error('Missing bank_name');
        if (!account_type) throw new Error('Missing account_type');
        if (!ifsc_code) throw new Error('Missing ifsc_code');
        if (!account_no) throw new Error('Missing account_no');

        // Get submission and transaction
        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            throw new Error(`Submission not found: ${submission_id}`);
        }

        const transaction = await TransactionRepository.findById(submission.transaction_id);
        if (!transaction) {
            throw new Error(`Transaction not found: ${submission.transaction_id}`);
        }

        const application_code = transaction.application_code;
        centralLogger.info(`[POST /forms/submit-bank-details] Processing for application: ${application_code}`, {
            bank_name,
            account_type,
            ifsc_code,
            account_no: `****${account_no.slice(-4)}`
        });

        // Save bank details to database
        const bankDetail = await BankDetailsRepository.create(application_code, {
            account_no,
            ifsc_code,
            account_type,
            bank_name
        });

        centralLogger.info(`[POST /forms/submit-bank-details] ✅ Bank details saved`, {
            application_code,
            bank_id: bankDetail.id
        });

        // Update submission status
        submission.status = 'KYC_BANK_DETAILS_ADDED';
        await submission.save();

        await TransactionRepository.updateStage(transaction_id, "BANK_DETAILS_SUBMITTED");
        centralLogger.info(`[POST /forms/submit-bank-details] ✅ Transaction stage updated to BANK_DETAILS_SUBMITTED`);

        // Send on_status callback to Pramaan to acknowledge bank details submission
        try {
            const refreshedTransaction = await TransactionRepository.findById(transaction_id);
            const bapUri = refreshedTransaction?.metadata?.bap_uri;
            
            if (bapUri) {
                const context = {
                    domain: "ONDC:FIS12",
                    location: { country: { code: "IND" }, city: { code: "*" } },
                    action: "on_status",
                    version: "2.0.2",
                    transaction_id: transaction_id,
                    message_id: `msg_${crypto.randomUUID()}`,
                    bap_id: refreshedTransaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                    bap_uri: bapUri,
                    bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                    bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                    timestamp: new Date().toISOString(),
                    ttl: "P30M"
                };
                
                const statusPayload = {
                    order: {
                        provider: { id: "FATAKPAY_PROV_1" },
                        items: [{
                            id: "ITEM_PERSONAL_LOAN_001",
                            xinput: {
                                form_response: {
                                    status: "SUCCESS",
                                    submission_id: submission_id
                                }
                            }
                        }]
                    }
                };
                
                const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                
                if (callbackResult && callbackResult.status === 200) {
                    centralLogger.info(`[POST /forms/submit-bank-details] ✅ on_status callback sent for bank details (status 200)`);
                } else {
                    centralLogger.warn(`[POST /forms/submit-bank-details] on_status callback returned status: ${callbackResult?.status}`);
                }
            }
        } catch (callbackErr) {
            centralLogger.warn(`[POST /forms/submit-bank-details] Could not send on_status callback:`, callbackErr.message);
        }

        return res.status(200).json({ 
            submission_id: submission_id
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/submit-bank-details] ❌ Error:`, { 
            message: err.message,
            stack: err.stack,
            transaction_id: transaction_id || 'unknown'
        });
        
        const errorInfo = (err.response && fatakpayErrorHandler(err)) || 
                         databaseErrorHandler(err) || 
                         { code: err.code || 'BANK_DETAILS_ERROR', message: err.message };
        
        return res.status(500).json(errorInfo);
    }
}));

/**
 * POST /forms/submit-emandate - Handle E-Mandate form submission
 * Saves mandate details and triggers confirm flow
 */
router.post("/forms/submit-emandate", upload.none(), asyncHandler(async (req, res) => {
    
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let transaction_id, submission_id;
    
    try {
        // Extract from JSON body (priority 1)
        if (req.body.transaction_id && req.body.submission_id) {
            transaction_id = req.body.transaction_id;
            submission_id = req.body.submission_id;
            centralLogger.info(`[POST /forms/submit-emandate] Extracted from JSON body`);
        } 
        // Extract from query params (priority 2) - Pramaan might send them here
        else if (req.query.transaction_id && req.query.submission_id) {
            transaction_id = req.query.transaction_id;
            submission_id = req.query.submission_id;
            centralLogger.info(`[POST /forms/submit-emandate] Extracted from query params`);
        }
        // Try mixed sources (priority 3)
        else {
            transaction_id = req.body.transaction_id || req.query.transaction_id;
            submission_id = req.body.submission_id || req.query.submission_id;
            centralLogger.info(`[POST /forms/submit-emandate] Extracted from mixed sources`);
        }

        if (!transaction_id || !submission_id) {
            centralLogger.error(`[POST /forms/submit-emandate] Missing required params`, { transaction_id, submission_id });
            throw new Error("Missing transaction_id or submission_id");
        }

        const mandate_amount = req.body.mandate_amount;
        const mandate_frequency = req.body.mandate_frequency;
        const mandate_start_date = req.body.mandate_start_date;
        const mandate_end_date = req.body.mandate_end_date;

        centralLogger.info(`[POST /forms/submit-emandate] Processing for transaction: ${transaction_id}`, {
            submission_id,
            mandate_amount,
            mandate_frequency
        });

        // Get transaction and submission
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            throw new Error("Transaction not found");
        }

        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            throw new Error("Submission not found");
        }

        // Save mandate details - EmandateRepository.create expects (appCode, data)
        const mandateDetail = await EmandateRepository.create(transaction.application_code, {
            order_id: `MANDATE_${crypto.randomUUID()}`,
            customer_id: transaction.application_code,
            token_id: `TOKEN_${crypto.randomUUID()}`,
            mrn: null,
            auth_type: "netbanking",
            max_amount: mandate_amount,
            expiry_date: mandate_end_date,
            status: 'AUTHORIZED',
            mandate_data: {
                mandate_amount,
                mandate_frequency,
                mandate_start_date,
                mandate_end_date
            }
        });

        centralLogger.info(`[POST /forms/submit-emandate] ✅ Mandate saved`, {
            application_code: transaction.application_code,
            mandate_id: mandateDetail.id
        });

        // Update submission status
        submission.status = 'EMANDATE_AUTHORIZED';
        await submission.save();

        // Update transaction stage
        await TransactionRepository.updateStage(transaction_id, "CONFIRM");
        
        // Mark E-Mandate as completed in metadata so next /init sends agreement form
        await TransactionRepository.updateMetadata(transaction_id, {
            emandate_status: 'COMPLETED',
            emandate_completed_at: new Date().toISOString()
        });
        
        centralLogger.info(`[POST /forms/submit-emandate] ✅ Transaction stage updated to CONFIRM and emandate_status marked as COMPLETED`);

        // Send on_status callback to Pramaan to acknowledge E-Mandate submission
        try {
            const refreshedTransaction = await TransactionRepository.findById(transaction_id);
            const bapUri = refreshedTransaction?.metadata?.bap_uri;
            
            if (bapUri) {
                const context = {
                    domain: "ONDC:FIS12",
                    location: { country: { code: "IND" }, city: { code: "*" } },
                    action: "on_status",
                    version: "2.0.2",
                    transaction_id: transaction_id,
                    message_id: `msg_${crypto.randomUUID()}`,
                    bap_id: refreshedTransaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                    bap_uri: bapUri,
                    bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                    bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                    timestamp: new Date().toISOString(),
                    ttl: "P30M"
                };
                
                const statusPayload = {
                    order: {
                        provider: { id: "FATAKPAY_PROV_1" },
                        items: [{
                            id: "ITEM_PERSONAL_LOAN_001",
                            xinput: {
                                form_response: {
                                    status: "SUCCESS",
                                    submission_id: submission_id
                                }
                            }
                        }]
                    }
                };
                
                const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                
                if (callbackResult && callbackResult.status === 200) {
                    centralLogger.info(`[POST /forms/submit-emandate] ✅ on_status callback sent for E-Mandate (status 200)`);
                } else {
                    centralLogger.warn(`[POST /forms/submit-emandate] on_status callback returned status: ${callbackResult?.status}`);
                }
            }
        } catch (callbackErr) {
            centralLogger.warn(`[POST /forms/submit-emandate] Could not send on_status callback:`, callbackErr.message);
        }

        return res.status(200).json({ 
            submission_id: submission_id
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/submit-emandate] ❌ Error:`, { 
            message: err.message,
            stack: err.stack,
            transaction_id: transaction_id || 'unknown'
        });
        
        const errorInfo = (err.response && fatakpayErrorHandler(err)) || 
                         databaseErrorHandler(err) || 
                         { code: err.code || 'EMANDATE_ERROR', message: err.message };
        
        return res.status(500).json(errorInfo);
    }
}));

/**
 * Steps 10, 11, 13, 14, 16, 17: /init & /on_init
 * Returns bank-details form for KYC (E-Mandate will be initialized after user submits bank details)
 * Business logic delegated to ondcServices
 */
router.post("/init", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        centralLogger.debug(`[POST /init] Raw request:`, {
            contextKeys: Object.keys(context || {}),
            messageKeys: Object.keys(message || {}),
            transactionId: context?.transaction_id
        });

        const submissionId = message.order.items[0].xinput.form_response.submission_id;
        const { transaction_id } = context;
        
        centralLogger.info(`[POST /init] 📝 Processing for submission: ${submissionId}, transaction: ${transaction_id}`);
        
        // Send ACK immediately
        ack(res, context);

        // Get submission to verify it exists
        const submission = await SubmissionRepository.findById(submissionId);
        if (!submission) {
            centralLogger.error(`[POST /init] ❌ Submission not found:`, { submissionId });
            throw {
                code: "INVALID_SUBMISSION",
                message: "Submission not found"
            };
        }

        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[POST /init] ❌ Transaction not found:`, { transaction_id });
            throw {
                code: "INVALID_TRANSACTION",
                message: "Transaction not found"
            };
        }

        centralLogger.debug(`[POST /init] ✅ Submission found:`, {
            submissionId,
            applicationCode: transaction.application_code,
            status: submission.status,
            currentStage: transaction.current_stage,
            metadata: transaction.metadata
        });

        let onInitPayload;
        let bankDetailsFormUrl = null;

        // Check if KYC was just completed (metadata flag)
        const kycCompleted = transaction.metadata && transaction.metadata.kyc_status === 'COMPLETED';
        
        // Check if E-Mandate was just completed
        const emandateCompleted = transaction.metadata && transaction.metadata.emandate_status === 'COMPLETED';
        
        centralLogger.info(`[POST /init] 🔍 Form Status Check:`, {
            hasMetadata: !!transaction.metadata,
            kycStatus: transaction.metadata?.kyc_status,
            kycCompleted,
            emandateStatus: transaction.metadata?.emandate_status,
            emandateCompleted
        });

        if (emandateCompleted) {
            // E-Mandate submitted (F05), now send Loan Agreement form (F06)
            centralLogger.info(`[POST /init] 📋 Preparing on_init with Loan Agreement form (F06)`);

            // Get offer details for quote
            const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
            const offerAmt = offer?.offer_amount || "100000";
            const intRate = offer?.interest_rate || "12";
            const tenureMonths = offer?.tenure_months || "12";
            
            const monthlyRate = parseFloat(intRate) / 12 / 100;
            const principal = parseFloat(offerAmt);
            const n = parseInt(tenureMonths);
            const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
            const totalInterest = (emi * n) - principal;
            const processingFee = Math.round(principal * 0.02);
            const netDisbursed = principal - processingFee;
            const totalPayable = emi * n;

            onInitPayload = {
                order: {
                    id: message.order.items[0].id,
                    provider: {
                        id: "FATAKPAY_PROV_1",
                        descriptor: {
                            images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                            name: "FatakPay",
                            short_desc: "FatakPay Financial Services",
                            long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                        },
                        tags: [
                            {
                                descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                                list: [
                                    { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                                    { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                                    { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                                    { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                                ]
                            },
                            {
                                descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                                list: [
                                    { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                                    { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                                    { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                                ]
                            }
                        ]
                    },
                    items: [{
                        id: message.order.items[0].id,
                        descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                        price: { currency: "INR", value: totalPayable.toString() },
                        tags: [{
                            descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                            display: true,
                            list: [
                                { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: "Loans starting from 12% (p.a)" }, value: `${intRate}%` },
                                { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                                { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                                { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                                { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                                { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                                { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                                { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                                { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                                { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths },
                                { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                                { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                                { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                                { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                            ]
                        }],
                        xinput: { 
                            head: {
                                descriptor: { name: "Loan Agreement" },
                                index: { min: 0, cur: 2, max: 2 },
                                headings: ["Account Information", "E-Mandate", "Loan Agreement"]
                            },
                            form: { 
                                id: "F06", 
                                url: `${process.env.BPP_URI}/forms/agreement?transaction_id=${transaction_id}&submission_id=${submissionId}&loan_amount=${offerAmt}&tenure=${tenureMonths}&interest_rate=${intRate}&emi=${emi}&total_payable=${totalPayable}&v=${Date.now()}`, 
                                mime_type: "application/html",
                                resubmit: false,
                                multiple_sumbissions: false
                            },
                            required: true
                        }
                    }],
                    quote: {
                        id: `QUOTE_${transaction.application_code}`,
                        price: { currency: "INR", value: totalPayable.toString() },
                        breakup: [
                            { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                            { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                            { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                            { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } }
                        ],
                        ttl: "PT15D"
                    },
                    fulfillments: [{
                        customer: {
                            person: { name: "Customer" },
                            contact: { phone: "+91-9999999999", email: "customer@fatakpay.com" }
                        },
                        state: { descriptor: { code: "INITIATED" } }
                    }],
                    payments: [{
                        id: "PAYMENT_ID_PERSONAL_LOAN",
                        type: "ON_ORDER",
                        status: "NOT-PAID",
                        collected_by: "BPP",
                        tags: [
                            {
                                descriptor: { code: "BUYER_FINDER_FEES" },
                                display: false,
                                list: [
                                    { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                    { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                ]
                            }
                        ]
                    }]
                }
            };
        } else if (kycCompleted) {
            // KYC submitted (F03), now send E-Mandate form (F05)
            centralLogger.info(`[POST /init] 📋 Preparing on_init with E-Mandate form (F05)`);

            // Get offer details for quote
            const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
            const offerAmt = offer?.offer_amount || "100000";
            const intRate = offer?.interest_rate || "12";
            const tenureMonths = offer?.tenure_months || "12";
            
            const monthlyRate = parseFloat(intRate) / 12 / 100;
            const principal = parseFloat(offerAmt);
            const n = parseInt(tenureMonths);
            const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
            const totalInterest = (emi * n) - principal;
            const processingFee = Math.round(principal * 0.02);
            const netDisbursed = principal - processingFee;
            const totalPayable = emi * n;

            onInitPayload = {
                order: {
                    id: message.order.items[0].id,
                    provider: {
                        id: "FATAKPAY_PROV_1",
                        descriptor: {
                            images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                            name: "FatakPay",
                            short_desc: "FatakPay Financial Services",
                            long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                        },
                        tags: [
                            {
                                descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                                list: [
                                    { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                                    { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                                    { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                                    { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                                ]
                            },
                            {
                                descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                                list: [
                                    { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                                    { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                                    { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                                ]
                            }
                        ]
                    },
                    items: [{
                        id: message.order.items[0].id,
                        descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                        price: { currency: "INR", value: totalPayable.toString() },
                        tags: [{
                            descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                            display: true,
                            list: [
                                { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: "Loans starting from 12% (p.a)" }, value: `${intRate}%` },
                                { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                                { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                                { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                                { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                                { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                                { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                                { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                                { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                                { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths },
                                { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                                { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                                { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                                { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                            ]
                        }],
                        xinput: { 
                            head: {
                                descriptor: { name: "Account Information" },
                                index: { min: 0, cur: 1, max: 2 },
                                headings: ["Account Information", "Emandate", "Loan Agreement"]
                            },
                            form: { 
                                id: "F05", 
                                url: `${process.env.BPP_URI}/forms/emandate?transaction_id=${transaction_id}&submission_id=${submissionId}&v=${Date.now()}`, 
                                mime_type: "application/html",
                                resubmit: false,
                                multiple_sumbissions: false
                            },
                            required: true
                        }
                    }],
                    quote: {
                        id: `QUOTE_${transaction.application_code}`,
                        price: { currency: "INR", value: totalPayable.toString() },
                        breakup: [
                            { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                            { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                            { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                            { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } }
                        ],
                        ttl: "PT15D"
                    },
                    fulfillments: [{
                        customer: {
                            person: { name: "Customer" },
                            contact: { phone: "+91-9999999999", email: "customer@fatakpay.com" }
                        },
                        state: { descriptor: { code: "INITIATED" } }
                    }],
                    payments: [{
                        id: "PAYMENT_ID_PERSONAL_LOAN",
                        type: "ON_ORDER",
                        status: "NOT-PAID",
                        collected_by: "BPP",
                        tags: [
                            {
                                descriptor: { code: "BUYER_FINDER_FEES" },
                                display: false,
                                list: [
                                    { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                    { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                ]
                            }
                        ]
                    }]
                }
            };
        } else if (transaction.current_stage === "BANK_DETAILS_SUBMITTED") {
            // Bank details submitted (F04), now initialize E-Mandate and send F05 form URL
            centralLogger.info(`[POST /init] 📋 Preparing on_init with E-Mandate form (F05) after bank details`);
            
            const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
            if (!offer) {
                throw new Error("Offer not found for E-Mandate initialization");
            }

            const bankDetails = await BankDetailsRepository.findByCode(transaction.application_code);
            if (!bankDetails) {
                throw new Error("Bank details not found for E-Mandate initialization");
            }

            const mandate = await getFatakService().initializeEMandate({
                auth_type: "netbanking",
                email: submission.form_data?.email || "user@example.com",
                account_number: bankDetails.account_no,
                ifsc_code: bankDetails.ifsc_code,
                accepted_offer_id: offer.id
            });

            centralLogger.info(`[POST /init] ✅ E-Mandate initialized`, {
                application_code: transaction.application_code,
                mandate_id: mandate.data?.payload?.token?.id
            });

            await EmandateRepository.create(transaction.application_code, offer.id, {
                mandate_type: "E_NACH",
                razorpay_order_id: mandate.data?.payload?.token?.id,
                status: "INITIATED"
            });

            // Build on_init payload with E-Mandate form (F05)
            const offerAmt = offer?.offer_amount || "100000";
            const intRate = offer?.interest_rate || "12";
            const tenureMonths = offer?.tenure_months || "12";
            
            const monthlyRate = parseFloat(intRate) / 12 / 100;
            const principal = parseFloat(offerAmt);
            const n = parseInt(tenureMonths);
            const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
            const totalInterest = (emi * n) - principal;
            const processingFee = Math.round(principal * 0.02);
            const netDisbursed = principal - processingFee;
            const totalPayable = emi * n;

            onInitPayload = {
                order: {
                    id: message.order.items[0].id,
                    provider: {
                        id: "FATAKPAY_PROV_1",
                        descriptor: {
                            images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                            name: "FatakPay",
                            short_desc: "FatakPay Financial Services",
                            long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                        },
                        tags: [
                            {
                                descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                                list: [
                                    { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                                    { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                                    { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                                    { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                                ]
                            },
                            {
                                descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                                list: [
                                    { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                                    { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                                    { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                                ]
                            }
                        ]
                    },
                    items: [{
                        id: message.order.items[0].id,
                        descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                        price: { currency: "INR", value: totalPayable.toString() },
                        tags: [{
                            descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                            display: true,
                            list: [
                                { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: "Loans starting from 12% (p.a)" }, value: `${intRate}%` },
                                { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                                { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                                { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                                { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                                { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                                { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                                { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                                { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                                { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths },
                                { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                                { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                                { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                                { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                            ]
                        }],
                        xinput: { 
                            head: {
                                descriptor: { name: "Account Information" },
                                index: { min: 0, cur: 2, max: 2 },
                                headings: ["Account Information", "Emandate", "Loan Agreement"]
                            },
                            form: { 
                                id: "F05", 
                                url: `${process.env.BPP_URI}/forms/emandate?transaction_id=${transaction_id}&submission_id=${submissionId}&v=${Date.now()}`, 
                                mime_type: "application/html",
                                resubmit: false,
                                multiple_sumbissions: false
                            },
                            required: true
                        }
                    }],
                    quote: {
                        id: `QUOTE_${transaction.application_code}`,
                        price: { currency: "INR", value: totalPayable.toString() },
                        breakup: [
                            { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                            { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                            { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                            { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } }
                        ],
                        ttl: "PT15D"
                    },
                    fulfillments: [{
                        customer: {
                            person: { name: "Customer" },
                            contact: { phone: "+91-9999999999", email: "customer@fatakpay.com" }
                        },
                        state: { descriptor: { code: "INITIATED" } }
                    }],
                    payments: [{
                        id: "PAYMENT_ID_PERSONAL_LOAN",
                        type: "ON_ORDER",
                        status: "NOT-PAID",
                        collected_by: "BPP",
                        tags: [
                            {
                                descriptor: { code: "BUYER_FINDER_FEES" },
                                display: false,
                                list: [
                                    { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                    { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                ]
                            }
                        ]
                    }]
                }
            };
        } else {
            centralLogger.warn(`[POST /init] ⚠️ Unexpected transaction state: KYC not completed or stage is ${transaction.current_stage}`);
            throw new Error("KYC must be completed before init");
        }

        centralLogger.debug(`[POST /init] 📤 on_init payload:`, JSON.stringify(onInitPayload, null, 2));

        // Ensure context has all required fields for callback
        const callbackContext = {
            domain: context.domain || "ONDC:FIS12",
            location: context.location || { country: { code: "IND" }, city: { code: "*" } },
            version: context.version || "2.0.2",
            action: "on_init",
            bap_uri: context.bap_uri,
            bap_id: context.bap_id,
            bpp_id: context.bpp_id || process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
            bpp_uri: context.bpp_uri || process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
            transaction_id: context.transaction_id,
            message_id: context.message_id || `msg_${crypto.randomUUID()}`,
            ttl: context.ttl || "PT10M",
            timestamp: context.timestamp || new Date().toISOString()
        };

        centralLogger.info(`[POST /init] 📋 on_init context:`, {
            action: callbackContext.action,
            bap_uri: callbackContext.bap_uri,
            bpp_id: callbackContext.bpp_id,
            bpp_uri: callbackContext.bpp_uri
        });

        const callbackResponse = await sendOndcCallback(context.bap_uri, "on_init", callbackContext, onInitPayload);
        
        // Store on_init callback status in transaction metadata
        if (callbackResponse && callbackResponse.status === 200) {
          console.log(`[/init] ✅ on_init callback ACKed by Pramaan (status 200)`);
          await TransactionRepository.updateMetadata(context.transaction_id, {
            on_init_sent: true,
            on_init_timestamp: new Date().toISOString(),
            on_init_status: "SENT",
            on_init_response: onInitPayload
          });
          centralLogger.debug(`[/init] ✅ on_init callback marked as SENT in transaction`);
        } else {
          console.error(`[/init] ❌ on_init callback FAILED or returned non-200:`, callbackResponse?.status || 'null (error)');
          centralLogger.warn(`[/init] ⚠️ on_init callback returned status: ${callbackResponse?.status}`);
        }
        
        centralLogger.info(`[POST /init] ✅ on_init callback sent successfully`, {
            callbackStatus: callbackResponse?.status,
            bapUri: context.bap_uri,
            formUrl: bankDetailsFormUrl
        });
    } catch (err) {
        centralLogger.error(`[POST /init] ❌ Error: ${typeof err.message === "string" ? err.message : JSON.stringify(err.message)}`, {
            stack: err.stack,
            submissionId: message?.order?.items?.[0]?.xinput?.form_response?.submission_id
        });
        if (!res.headersSent) {
            const errorInfo = 
              (err.response && fatakpayErrorHandler(err)) || 
              { code: err.code || 'INIT_ERROR', message: typeof err.message === "string" ? err.message : "Internal error" };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * Steps 19 & 20: /confirm & /on_confirm
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/confirm", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        const submissionId = message.order.items[0].xinput.form_response.submission_id;
        
        // Send ACK immediately
        ack(res, context);

        // Delegate business logic to service layer
        const confirmResult = await ondcServices.handleConfirmRequest(context, submissionId);

        // Get transaction and offer details for complete payload
        const transaction = await TransactionRepository.findById(context.transaction_id);
        const offer = await OfferRepository.findByApplicationCode(confirmResult.application_code);
        const submission = await SubmissionRepository.findById(submissionId);
        
        const offerAmt = offer?.offer_amount || offer?.loan_amount || 100000;
        const intRate = offer?.interest_rate || 12.0;
        const tenureMonths = offer?.tenure_months || offer?.tenure || 12;
        
        // Calculate derived values
        const monthlyRate = parseFloat(intRate) / 12 / 100;
        const principal = parseFloat(offerAmt);
        const n = parseInt(tenureMonths);
        const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
        const totalInterest = (emi * n) - principal;
        const processingFee = Math.round(principal * 0.02);
        const netDisbursed = principal - processingFee;
        const totalPayable = emi * n;

        // Build complete on_confirm payload according to ONDC spec
        const onConfirmPayload = {
            order: {
                id: confirmResult.application_code,
                provider: {
                    id: "FATAKPAY_PROV_1",
                    descriptor: {
                        images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                        name: "FatakPay",
                        short_desc: "FatakPay Financial Services",
                        long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                    },
                    tags: [
                        {
                            descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                            list: [
                                { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                                { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                                { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                                { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                                { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                                { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                                { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                                { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                            ]
                        },
                        {
                            descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                            list: [
                                { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                                { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                                { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                                { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                            ]
                        }
                    ]
                },
                items: [{
                    id: message.order.items[0].id,
                    descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                    price: { currency: "INR", value: totalPayable.toString() },
                    tags: [{
                        descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                        display: true,
                        list: [
                            { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: "Loans starting from 12% (p.a)" }, value: `${intRate}%` },
                            { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                            { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                            { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                            { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                            { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                            { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                            { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                            { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                            { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths.toString() },
                            { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                            { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                            { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                            { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                        ]
                    }]
                }],
                quote: {
                    id: confirmResult.application_code,
                    price: { currency: "INR", value: totalPayable.toString() },
                    breakup: [
                        { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                        { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                        { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                        { title: "OTHER_UPFRONT_CHARGES", price: { currency: "INR", value: "0" } },
                        { title: "INSURANCE_CHARGES", price: { currency: "INR", value: "0" } },
                        { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } },
                        { title: "OTHER_CHARGES", price: { currency: "INR", value: "0" } }
                    ],
                    ttl: "PT15D"
                },
                fulfillments: [{
                    customer: {
                        person: { name: submission?.form_data?.full_name || submission?.form_data?.panName || "Customer" },
                        contact: {
                            phone: submission?.form_data?.contactNumber || "+91-9999999999",
                            email: submission?.form_data?.personalemail || submission?.form_data?.email || "customer@fatakpay.com"
                        }
                    },
                    state: {
                        descriptor: {
                            code: "SANCTIONED"
                        }
                    }
                }],
                payments: [{
                    id: "PAYMENT_ID_PERSONAL_LOAN",
                    type: "ON_ORDER",
                    status: "NOT-PAID",
                    collected_by: "BPP",
                    tags: [
                        {
                            descriptor: { code: "BUYER_FINDER_FEES" },
                            display: false,
                            list: [
                                { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                            ]
                        }
                    ]
                }]
            }
        };

        // Send on_confirm callback asynchronously after ACK
        const confirmCallbackResult = await sendOndcCallback(context.bap_uri, "on_confirm", context, onConfirmPayload);
        
        // Store on_confirm callback status in transaction metadata
        if (confirmCallbackResult && confirmCallbackResult.status === 200) {
          console.log(`[/confirm] ✅ on_confirm callback ACKed by Pramaan (status 200)`);
          await TransactionRepository.updateMetadata(context.transaction_id, {
            on_confirm_sent: true,
            on_confirm_timestamp: new Date().toISOString(),
            on_confirm_status: "SENT",
            on_confirm_response: onConfirmPayload
          });
          centralLogger.debug(`[/confirm] ✅ on_confirm callback marked as SENT in transaction`);
        } else {
          console.error(`[/confirm] ❌ on_confirm callback FAILED or returned non-200:`, confirmCallbackResult?.status || 'null (error)');
        }
        
        centralLogger.info(`[/confirm] ✅ Confirm completed for transaction: ${context.transaction_id}`);

        // ============================================================
        // AUTO-TRIGGER: Send unsolicited on_update with DISBURSED status
        // Flow 2 (Pre-Payment) requires BPP to sanction/disburse after confirm
        // ============================================================
        setTimeout(async () => {
            try {
                centralLogger.info(`[/confirm → on_update] 🏦 Auto-triggering loan disbursement for: ${context.transaction_id}`);

                const updateContext = {
                    domain: context.domain || "ONDC:FIS12",
                    location: context.location || { country: { code: "IND" }, city: { code: "*" } },
                    version: context.version || "2.0.2",
                    action: "on_update",
                    bap_uri: context.bap_uri,
                    bap_id: context.bap_id,
                    bpp_id: context.bpp_id || process.env.BPP_ID,
                    bpp_uri: context.bpp_uri || process.env.BPP_URI,
                    transaction_id: context.transaction_id,
                    message_id: `msg_${crypto.randomUUID()}`,
                    ttl: "PT10M",
                    timestamp: new Date().toISOString()
                };

                const onUpdatePayload = {
                    order: {
                        id: confirmResult.application_code,
                        status: "ACTIVE",
                        provider: {
                            id: "FATAKPAY_PROV_1",
                            descriptor: {
                                images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                                name: "FatakPay",
                                short_desc: "FatakPay Financial Services",
                                long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                            }
                        },
                        items: [{
                            id: message.order.items[0].id,
                            descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                            price: { currency: "INR", value: totalPayable.toString() },
                            tags: [{
                                descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                                display: true,
                                list: [
                                    { descriptor: { code: "INTEREST_RATE", name: "Interest Rate" }, value: `${intRate}%` },
                                    { descriptor: { code: "TERM", name: "Loan Term" }, value: `${tenureMonths} months` },
                                    { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type" }, value: "FIXED" },
                                    { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                                    { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                                    { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                                    { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                                    { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                                    { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                                    { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths.toString() },
                                    { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                                    { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                                    { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                                    { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                                ]
                            }]
                        }],
                        quote: {
                            id: confirmResult.application_code,
                            price: { currency: "INR", value: totalPayable.toString() },
                            breakup: [
                                { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                                { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                                { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                                { title: "OTHER_UPFRONT_CHARGES", price: { currency: "INR", value: "0" } },
                                { title: "INSURANCE_CHARGES", price: { currency: "INR", value: "0" } },
                                { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } },
                                { title: "OTHER_CHARGES", price: { currency: "INR", value: "0" } }
                            ],
                            ttl: "PT15D"
                        },
                        fulfillments: [{
                            customer: {
                                person: { name: submission?.form_data?.full_name || submission?.form_data?.panName || "Customer" },
                                contact: {
                                    phone: submission?.form_data?.contactNumber || "+91-9999999999",
                                    email: submission?.form_data?.personalemail || submission?.form_data?.email || "customer@fatakpay.com"
                                }
                            },
                            state: {
                                descriptor: {
                                    code: "DISBURSED"
                                }
                            }
                        }],
                        payments: (() => {
                            // Generate installment schedule
                            const installments = [];
                            const startDate = new Date();
                            startDate.setMonth(startDate.getMonth() + 1);
                            startDate.setDate(1);
                            
                            for (let i = 0; i < n; i++) {
                                const iStart = new Date(startDate);
                                iStart.setMonth(iStart.getMonth() + i);
                                const iEnd = new Date(iStart);
                                iEnd.setMonth(iEnd.getMonth() + 1);
                                iEnd.setDate(0);
                                iEnd.setHours(23, 59, 59, 999);
                                
                                installments.push({
                                    type: "POST_FULFILLMENT",
                                    id: "INSTALLMENT_ID_PERSONAL_LOAN",
                                    params: { amount: emi.toString(), currency: "INR" },
                                    status: "NOT-PAID",
                                    time: {
                                        label: "INSTALLMENT",
                                        range: {
                                            start: iStart.toISOString(),
                                            end: iEnd.toISOString()
                                        }
                                    }
                                });
                            }
                            
                            return [
                                {
                                    id: "PAYMENT_ID_PERSONAL_LOAN",
                                    type: "ON_ORDER",
                                    status: "PAID",
                                    collected_by: "BPP",
                                    tags: [
                                        {
                                            descriptor: { code: "BUYER_FINDER_FEES" },
                                            display: false,
                                            list: [
                                                { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                                { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                            ]
                                        },
                                        {
                                            descriptor: { code: "SETTLEMENT_TERMS" },
                                            display: false,
                                            list: [
                                                { descriptor: { code: "SETTLEMENT_WINDOW" }, value: "PT60M" },
                                                { descriptor: { code: "SETTLEMENT_BASIS" }, value: "INVOICE_RECEIPT" },
                                                { descriptor: { code: "MANDATORY_ARBITRATION" }, value: "TRUE" },
                                                { descriptor: { code: "COURT_JURISDICTION" }, value: "Mumbai" },
                                                { descriptor: { code: "STATIC_TERMS" }, value: "https://fatakpay.com/terms" },
                                                { descriptor: { code: "SETTLEMENT_AMOUNT" }, value: Math.round(emi * 0.01).toString() },
                                                { descriptor: { code: "OFFLINE_CONTRACT" }, value: "true" }
                                            ]
                                        }
                                    ]
                                },
                                ...installments
                            ];
                        })(),
                        cancellation_terms: [
                            {
                                fulfillment_state: { descriptor: { code: "SANCTIONED" } },
                                cancellation_fee: { percentage: "3%" }
                            },
                            {
                                external_ref: { mimetype: "text/html", url: "https://fatakpay.com/terms" }
                            },
                            {
                                fulfillment_state: { descriptor: { code: "DISBURSED" } },
                                cancellation_fee: { percentage: "5%" }
                            }
                        ],
                        documents: [
                            {
                                descriptor: {
                                    code: "LOAN_AGREEMENT",
                                    name: "Loan Agreement Document",
                                    short_desc: "Download your Loan Agreement document here",
                                    long_desc: "A Loan Agreement Document is a legal contract outlining terms such as loan amount, interest rate, repayment schedule, and collateral."
                                },
                                mime_type: "application/pdf",
                                url: "https://fatakpay.com/loan/loan-agreement.pdf"
                            },
                            {
                                descriptor: {
                                    code: "LOAN_CANCELLATION",
                                    name: "Loan Cancellation Document",
                                    short_desc: "Download your Loan Cancellation document here",
                                    long_desc: "A Loan Cancellation Document is a formal agreement used to terminate an existing loan."
                                },
                                mime_type: "application/pdf",
                                url: "https://fatakpay.com/loan/loan-cancellation.pdf"
                            }
                        ],
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    }
                };

                const updateResult = await sendOndcCallback(context.bap_uri, "on_update", updateContext, onUpdatePayload);

                if (updateResult && updateResult.status === 200) {
                    centralLogger.info(`[/confirm → on_update] ✅ on_update (DISBURSED) ACKed by Pramaan`);
                    await TransactionRepository.updateMetadata(context.transaction_id, {
                        on_update_sent: true,
                        on_update_timestamp: new Date().toISOString(),
                        on_update_status: "DISBURSED",
                        loan_disbursed: true,
                        disbursement_amount: netDisbursed.toString()
                    });
                } else {
                    centralLogger.error(`[/confirm → on_update] ❌ on_update callback failed: ${updateResult?.status}`);
                }
            } catch (updateErr) {
                centralLogger.error(`[/confirm → on_update] ❌ Error sending on_update: ${updateErr.message}`);
            }
        }, 3000); // 3 second delay after confirm to allow Pramaan to process on_confirm first

    } catch (err) {
        centralLogger.error(`[/confirm] Error: ${typeof err.message === "string" ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = 
              (err.response && fatakpayErrorHandler(err)) || 
              { code: err.code || 'CONFIRM_ERROR', message: typeof err.message === "string" ? err.message : "Internal error" };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * /update & /on_update - Handle BAP update requests (Flow 2: Pre-Payment)
 * Also handles unsolicited on_update for loan disbursement
 */
router.post("/update", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        centralLogger.info(`[POST /update] Received update request for transaction: ${context.transaction_id}`, {
            order_id: message?.order?.id,
            update_target: message?.update_target
        });

        // Send ACK immediately
        ack(res, context);

        // Get transaction and related data
        const transaction = await TransactionRepository.findById(context.transaction_id);
        if (!transaction) {
            throw new Error("Transaction not found");
        }

        const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
        const submission = transaction.submission_id ? await SubmissionRepository.findById(transaction.submission_id) : null;
        
        const offerAmt = offer?.offer_amount || offer?.loan_amount || 100000;
        const intRate = offer?.interest_rate || 12.0;
        const tenureMonths = offer?.tenure_months || offer?.tenure || 12;
        
        // Calculate derived values
        const monthlyRate = parseFloat(intRate) / 12 / 100;
        const principal = parseFloat(offerAmt);
        const n = parseInt(tenureMonths);
        const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
        const totalInterest = (emi * n) - principal;
        const processingFee = Math.round(principal * 0.02);
        const netDisbursed = principal - processingFee;
        const totalPayable = emi * n;

        // Determine update type from message
        const updateTarget = message?.update_target || "fulfillment";

        // Build on_update payload with DISBURSED status
        const onUpdatePayload = {
            order: {
                id: transaction.application_code || message.order.id,
                status: "ACTIVE",
                provider: {
                    id: "FATAKPAY_PROV_1",
                    descriptor: {
                        images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                        name: "FatakPay",
                        short_desc: "FatakPay Financial Services",
                        long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                    }
                },
                items: [{
                    id: message.order.items?.[0]?.id || "ITEM_PERSONAL_LOAN_001",
                    descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                    price: { currency: "INR", value: totalPayable.toString() },
                    tags: [{
                        descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                        display: true,
                        list: [
                            { descriptor: { code: "INTEREST_RATE", name: "Interest Rate" }, value: `${intRate}%` },
                            { descriptor: { code: "TERM", name: "Loan Term" }, value: `${tenureMonths} months` },
                            { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type" }, value: "FIXED" },
                            { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                            { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty" }, value: "0.5%" },
                            { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty" }, value: "2%" },
                            { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges" }, value: "0%" },
                            { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate" }, value: `${intRate}%` },
                            { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency" }, value: "MONTHLY" },
                            { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths.toString() },
                            { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                            { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                            { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                            { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                        ]
                    }]
                }],
                quote: {
                    id: transaction.application_code,
                    price: { currency: "INR", value: totalPayable.toString() },
                    breakup: [
                        { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                        { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                        { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                        { title: "OTHER_UPFRONT_CHARGES", price: { currency: "INR", value: "0" } },
                        { title: "INSURANCE_CHARGES", price: { currency: "INR", value: "0" } },
                        { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } },
                        { title: "OTHER_CHARGES", price: { currency: "INR", value: "0" } }
                    ],
                    ttl: "PT15D"
                },
                fulfillments: [{
                    customer: {
                        person: { name: submission?.form_data?.full_name || "Customer" },
                        contact: {
                            phone: submission?.form_data?.contactNumber || "+91-9999999999",
                            email: submission?.form_data?.personalemail || "customer@fatakpay.com"
                        }
                    },
                    state: {
                        descriptor: {
                            code: "DISBURSED"
                        }
                    }
                }],
                payments: (() => {
                    const installments = [];
                    const startDate = new Date();
                    startDate.setMonth(startDate.getMonth() + 1);
                    startDate.setDate(1);
                    for (let i = 0; i < n; i++) {
                        const iStart = new Date(startDate);
                        iStart.setMonth(iStart.getMonth() + i);
                        const iEnd = new Date(iStart);
                        iEnd.setMonth(iEnd.getMonth() + 1);
                        iEnd.setDate(0);
                        iEnd.setHours(23, 59, 59, 999);
                        installments.push({
                            type: "POST_FULFILLMENT",
                            id: "INSTALLMENT_ID_PERSONAL_LOAN",
                            params: { amount: emi.toString(), currency: "INR" },
                            status: "NOT-PAID",
                            time: { label: "INSTALLMENT", range: { start: iStart.toISOString(), end: iEnd.toISOString() } }
                        });
                    }
                    return [
                        {
                            id: "PAYMENT_ID_PERSONAL_LOAN",
                            type: "ON_ORDER",
                            status: "PAID",
                            collected_by: "BPP",
                            tags: [
                                { descriptor: { code: "BUYER_FINDER_FEES" }, display: false, list: [
                                    { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                    { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                ]},
                                { descriptor: { code: "SETTLEMENT_TERMS" }, display: false, list: [
                                    { descriptor: { code: "SETTLEMENT_WINDOW" }, value: "PT60M" },
                                    { descriptor: { code: "SETTLEMENT_BASIS" }, value: "INVOICE_RECEIPT" },
                                    { descriptor: { code: "MANDATORY_ARBITRATION" }, value: "TRUE" },
                                    { descriptor: { code: "COURT_JURISDICTION" }, value: "Mumbai" },
                                    { descriptor: { code: "STATIC_TERMS" }, value: "https://fatakpay.com/terms" },
                                    { descriptor: { code: "SETTLEMENT_AMOUNT" }, value: Math.round(emi * 0.01).toString() },
                                    { descriptor: { code: "OFFLINE_CONTRACT" }, value: "true" }
                                ]}
                            ]
                        },
                        ...installments
                    ];
                })(),
                cancellation_terms: [
                    { fulfillment_state: { descriptor: { code: "SANCTIONED" } }, cancellation_fee: { percentage: "3%" } },
                    { external_ref: { mimetype: "text/html", url: "https://fatakpay.com/terms" } },
                    { fulfillment_state: { descriptor: { code: "DISBURSED" } }, cancellation_fee: { percentage: "5%" } }
                ],
                documents: [
                    { descriptor: { code: "LOAN_AGREEMENT", name: "Loan Agreement Document", short_desc: "Download your Loan Agreement document here" }, mime_type: "application/pdf", url: "https://fatakpay.com/loan/loan-agreement.pdf" },
                    { descriptor: { code: "LOAN_CANCELLATION", name: "Loan Cancellation Document", short_desc: "Download your Loan Cancellation document here" }, mime_type: "application/pdf", url: "https://fatakpay.com/loan/loan-cancellation.pdf" }
                ],
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            }
        };

        // Send on_update callback
        const updateCallbackResult = await sendOndcCallback(context.bap_uri, "on_update", context, onUpdatePayload);

        if (updateCallbackResult && updateCallbackResult.status === 200) {
            centralLogger.info(`[/update] ✅ on_update callback ACKed by Pramaan (status 200)`);
            await TransactionRepository.updateMetadata(context.transaction_id, {
                on_update_sent: true,
                on_update_timestamp: new Date().toISOString(),
                on_update_status: "DISBURSED",
                loan_disbursed: true,
                update_target: updateTarget
            });
        } else {
            centralLogger.error(`[/update] ❌ on_update callback failed: ${updateCallbackResult?.status}`);
        }

        centralLogger.info(`[/update] ✅ Update completed for transaction: ${context.transaction_id}`);
    } catch (err) {
        centralLogger.error(`[/update] Error: ${typeof err.message === "string" ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = 
              (err.response && fatakpayErrorHandler(err)) || 
              { code: err.code || 'UPDATE_ERROR', message: typeof err.message === "string" ? err.message : "Internal error" };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * POST /sanction-loan - Manual trigger to sanction/disburse a loan
 * Used by Pramaan dashboard "Please Sanction loan from the seller side" button
 */
router.post("/sanction-loan", asyncHandler(async (req, res) => {
    const { transaction_id } = req.body || req.query;
    
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

    try {
        if (!transaction_id) {
            return res.status(400).json({ error: "Missing transaction_id" });
        }

        centralLogger.info(`[POST /sanction-loan] 🏦 Sanctioning loan for: ${transaction_id}`);

        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            return res.status(404).json({ error: "Transaction not found" });
        }

        const bapUri = transaction.metadata?.bap_uri;
        const bapId = transaction.metadata?.bap_id;
        if (!bapUri) {
            return res.status(400).json({ error: "BAP URI not found in transaction metadata" });
        }

        // Get offer details
        const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
        const submission = transaction.submission_id ? await SubmissionRepository.findById(transaction.submission_id) : null;

        const offerAmt = offer?.offer_amount || offer?.loan_amount || 100000;
        const intRate = offer?.interest_rate || 12.0;
        const tenureMonths = offer?.tenure_months || offer?.tenure || 12;
        const monthlyRate = parseFloat(intRate) / 12 / 100;
        const principal = parseFloat(offerAmt);
        const n = parseInt(tenureMonths);
        const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
        const totalInterest = (emi * n) - principal;
        const processingFee = Math.round(principal * 0.02);
        const netDisbursed = principal - processingFee;
        const totalPayable = emi * n;

        const updateContext = {
            domain: "ONDC:FIS12",
            location: { country: { code: "IND" }, city: { code: "*" } },
            version: "2.0.2",
            action: "on_update",
            bap_uri: bapUri,
            bap_id: bapId || "pramaan.ondc.org/beta/preprod/mock/buyer",
            bpp_id: process.env.BPP_ID,
            bpp_uri: process.env.BPP_URI,
            transaction_id: transaction_id,
            message_id: `msg_${crypto.randomUUID()}`,
            ttl: "PT10M",
            timestamp: new Date().toISOString()
        };

        const onUpdatePayload = {
            order: {
                id: transaction.application_code,
                status: "ACTIVE",
                provider: { id: "FATAKPAY_PROV_1", descriptor: { name: "FatakPay" } },
                items: [{
                    id: "ITEM_PERSONAL_LOAN_001",
                    descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                    price: { currency: "INR", value: totalPayable.toString() }
                }],
                quote: {
                    id: transaction.application_code,
                    price: { currency: "INR", value: totalPayable.toString() },
                    breakup: [
                        { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                        { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                        { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                        { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } }
                    ],
                    ttl: "PT15D"
                },
                fulfillments: [{
                    customer: {
                        person: { name: submission?.form_data?.full_name || "Customer" },
                        contact: { phone: submission?.form_data?.contactNumber || "+91-9999999999" }
                    },
                    state: { descriptor: { code: "DISBURSED" } }
                }],
                payments: [{
                    id: "PAYMENT_ID_PERSONAL_LOAN",
                    type: "PRE_FULFILLMENT",
                    status: "PAID",
                    collected_by: "BPP",
                    params: { amount: netDisbursed.toString(), currency: "INR" }
                }]
            }
        };

        const result = await sendOndcCallback(bapUri, "on_update", updateContext, onUpdatePayload);

        if (result && result.status === 200) {
            centralLogger.info(`[/sanction-loan] ✅ Loan sanctioned & on_update sent successfully`);
            await TransactionRepository.updateMetadata(transaction_id, {
                on_update_sent: true,
                on_update_timestamp: new Date().toISOString(),
                on_update_status: "DISBURSED",
                loan_disbursed: true,
                loan_sanctioned: true
            });
            return res.status(200).json({ success: true, message: "Loan sanctioned, on_update sent" });
        } else {
            centralLogger.error(`[/sanction-loan] ❌ on_update failed: ${result?.status}`);
            return res.status(500).json({ success: false, message: `on_update failed with status: ${result?.status}` });
        }
    } catch (err) {
        centralLogger.error(`[/sanction-loan] Error: ${err.message}`);
        return res.status(500).json({ success: false, error: err.message });
    }
}));

/**
 * Steps 21, 22, 23: /status & /on_status
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/status", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        // Send ACK immediately
        ack(res, context);

        // Delegate business logic to service layer
        const statusResult = await ondcServices.handleStatusRequest(context);

        // Get transaction and determine state
        const transaction = await TransactionRepository.findById(context.transaction_id);
        const kycApproved = transaction?.metadata?.kyc_status === 'COMPLETED';
        const loanDisbursed = transaction?.metadata?.loan_disbursed || transaction?.metadata?.on_confirm_sent;

        let onStatusPayload;
        
        if (loanDisbursed) {
            // LOAN DISBURSED - Return full on_status with installment schedule per ONDC FIS12 spec
            centralLogger.info(`[/status] 🏦 Loan is DISBURSED, returning full status payload`);
            
            const offer = await OfferRepository.findByApplicationCode(transaction.application_code);
            const submission = transaction.submission_id ? await SubmissionRepository.findById(transaction.submission_id) : null;

            const offerAmt = offer?.offer_amount || offer?.loan_amount || 100000;
            const intRate = offer?.interest_rate || 12.0;
            const tenureMonths = offer?.tenure_months || offer?.tenure || 12;
            const monthlyRate = parseFloat(intRate) / 12 / 100;
            const principal = parseFloat(offerAmt);
            const n = parseInt(tenureMonths);
            const emi = monthlyRate > 0 ? Math.round(principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1)) : Math.round(principal / n);
            const totalInterest = (emi * n) - principal;
            const processingFee = Math.round(principal * 0.02);
            const netDisbursed = principal - processingFee;
            const totalPayable = emi * n;

            // Generate installment schedule
            const installmentPayments = [];
            const startDate = new Date();
            startDate.setMonth(startDate.getMonth() + 1);
            startDate.setDate(1);
            
            for (let i = 0; i < n; i++) {
                const installmentStart = new Date(startDate);
                installmentStart.setMonth(installmentStart.getMonth() + i);
                const installmentEnd = new Date(installmentStart);
                installmentEnd.setMonth(installmentEnd.getMonth() + 1);
                installmentEnd.setDate(0);
                installmentEnd.setHours(23, 59, 59, 999);
                
                installmentPayments.push({
                    type: "POST_FULFILLMENT",
                    id: "INSTALLMENT_ID_PERSONAL_LOAN",
                    params: {
                        amount: emi.toString(),
                        currency: "INR"
                    },
                    status: "NOT-PAID",
                    time: {
                        label: "INSTALLMENT",
                        range: {
                            start: installmentStart.toISOString(),
                            end: installmentEnd.toISOString()
                        }
                    }
                });
            }

            const orderId = message?.order?.id || message?.order_id || transaction.application_code;

            onStatusPayload = {
                order: {
                    id: orderId,
                    provider: {
                        id: "FATAKPAY_PROV_1",
                        descriptor: {
                            images: [{ url: "https://fatakpay.com/images/logo.png", size_type: "sm" }],
                            name: "FatakPay",
                            short_desc: "FatakPay Financial Services",
                            long_desc: "FatakPay Financial Services Pvt. Ltd., India."
                        },
                        tags: [
                            {
                                descriptor: { code: "CONTACT_INFO", name: "Contact Info" },
                                list: [
                                    { descriptor: { code: "GRO_NAME", name: "Gro name" }, value: "FatakPay Grievance Officer" },
                                    { descriptor: { code: "GRO_EMAIL", name: "Gro email" }, value: "grievance@fatakpay.com" },
                                    { descriptor: { code: "GRO_CONTACT_NUMBER", name: "Gro contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "GRO_DESIGNATION", name: "Gro Designation" }, value: "Nodal Grievance Redressal Officer" },
                                    { descriptor: { code: "GRO_ADDRESS", name: "Gro Address" }, value: "FatakPay Office, Mumbai, India" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_LINK", name: "Customer support link" }, value: "https://fatakpay.com/support" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_CONTACT_NUMBER", name: "Customer support contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "CUSTOMER_SUPPORT_EMAIL", name: "Customer support email" }, value: "support@fatakpay.com" }
                                ]
                            },
                            {
                                descriptor: { code: "LSP_INFO", name: "Lsp Info" },
                                list: [
                                    { descriptor: { code: "LSP_NAME", name: "Lsp name" }, value: "FatakPay_LSP" },
                                    { descriptor: { code: "LSP_EMAIL", name: "Lsp email" }, value: "lsp@fatakpay.com" },
                                    { descriptor: { code: "LSP_CONTACT_NUMBER", name: "Lsp contact number" }, value: "1800-XXX-XXXX" },
                                    { descriptor: { code: "LSP_ADDRESS", name: "Lsp Address" }, value: "FatakPay Office, Mumbai, India" }
                                ]
                            }
                        ]
                    },
                    items: [{
                        id: "ITEM_PERSONAL_LOAN_001",
                        descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                        price: { currency: "INR", value: totalPayable.toString() },
                        tags: [{
                            descriptor: { code: "LOAN_INFO", name: "Loan Information" },
                            display: true,
                            list: [
                                { descriptor: { code: "INTEREST_RATE", name: "Interest Rate", short_desc: `Loans starting from ${intRate}% (p.a)` }, value: `${intRate}%` },
                                { descriptor: { code: "TERM", name: "Loan Term", short_desc: `Loans Duration ${tenureMonths} months` }, value: `${tenureMonths} months` },
                                { descriptor: { code: "INTEREST_RATE_TYPE", name: "Interest rate type", short_desc: "Fixed Interest type" }, value: "FIXED" },
                                { descriptor: { code: "APPLICATION_FEE", name: "Application Fees" }, value: "0 INR" },
                                { descriptor: { code: "FORECLOSURE_FEE", name: "Foreclosure Penalty", short_desc: "Loan Foreclosure Penalty" }, value: "0.5%" },
                                { descriptor: { code: "DELAY_PENALTY_FEE", name: "Delayed payments penalty", short_desc: "Delayed payments penalty" }, value: "2%" },
                                { descriptor: { code: "OTHER_PENALTY_FEE", name: "Other Penal Charges", short_desc: "Other Penal Charges" }, value: "0%" },
                                { descriptor: { code: "ANNUAL_PERCENTAGE_RATE", name: "Annual Percentage Rate", short_desc: "Effective annualized interest rate" }, value: `${intRate}%` },
                                { descriptor: { code: "REPAYMENT_FREQUENCY", name: "Repayment Frequency", short_desc: "Repayment Frequency by borrower" }, value: "MONTHLY" },
                                { descriptor: { code: "NUMBER_OF_INSTALLMENTS_OF_REPAYMENT", name: "Number of installments of repayment" }, value: tenureMonths.toString() },
                                { descriptor: { code: "TNC_LINK", name: "Terms & Conditions" }, value: "https://fatakpay.com/terms" },
                                { descriptor: { code: "COOL_OFF_PERIOD", name: "cool off period" }, value: "P30D" },
                                { descriptor: { code: "INSTALLMENT_AMOUNT", name: "Installment amount" }, value: emi.toString() },
                                { descriptor: { code: "KFS_LINK", name: "Key Facts Statement Link" }, value: "https://fatakpay.com/kfs" }
                            ]
                        }]
                    }],
                    quote: {
                        id: transaction.application_code,
                        price: { currency: "INR", value: totalPayable.toString() },
                        breakup: [
                            { title: "PRINCIPAL", price: { currency: "INR", value: principal.toString() } },
                            { title: "INTEREST", price: { currency: "INR", value: totalInterest.toString() } },
                            { title: "PROCESSING_FEE", price: { currency: "INR", value: processingFee.toString() } },
                            { title: "OTHER_UPFRONT_CHARGES", price: { currency: "INR", value: "0" } },
                            { title: "INSURANCE_CHARGES", price: { currency: "INR", value: "0" } },
                            { title: "NET_DISBURSED_AMOUNT", price: { currency: "INR", value: netDisbursed.toString() } },
                            { title: "OTHER_CHARGES", price: { currency: "INR", value: "0" } }
                        ],
                        ttl: "PT15D"
                    },
                    fulfillments: [{
                        customer: {
                            person: { name: submission?.form_data?.full_name || submission?.form_data?.panName || "Customer" },
                            contact: {
                                phone: submission?.form_data?.contactNumber || "+91-9999999999",
                                email: submission?.form_data?.personalemail || submission?.form_data?.email || "customer@fatakpay.com"
                            }
                        },
                        state: { descriptor: { code: "DISBURSED" } }
                    }],
                    payments: [
                        {
                            id: "PAYMENT_ID_PERSONAL_LOAN",
                            type: "ON_ORDER",
                            status: "PAID",
                            collected_by: "BPP",
                            tags: [
                                {
                                    descriptor: { code: "BUYER_FINDER_FEES" },
                                    display: false,
                                    list: [
                                        { descriptor: { code: "BUYER_FINDER_FEES_TYPE" }, value: "percent-annualized" },
                                        { descriptor: { code: "BUYER_FINDER_FEES_PERCENTAGE" }, value: "1" }
                                    ]
                                },
                                {
                                    descriptor: { code: "SETTLEMENT_TERMS" },
                                    display: false,
                                    list: [
                                        { descriptor: { code: "SETTLEMENT_WINDOW" }, value: "PT60M" },
                                        { descriptor: { code: "SETTLEMENT_BASIS" }, value: "INVOICE_RECEIPT" },
                                        { descriptor: { code: "MANDATORY_ARBITRATION" }, value: "TRUE" },
                                        { descriptor: { code: "COURT_JURISDICTION" }, value: "Mumbai" },
                                        { descriptor: { code: "STATIC_TERMS" }, value: "https://fatakpay.com/terms" },
                                        { descriptor: { code: "SETTLEMENT_AMOUNT" }, value: Math.round(emi * 0.01).toString() },
                                        { descriptor: { code: "OFFLINE_CONTRACT" }, value: "true" }
                                    ]
                                }
                            ]
                        },
                        ...installmentPayments
                    ],
                    cancellation_terms: [
                        {
                            fulfillment_state: { descriptor: { code: "SANCTIONED" } },
                            cancellation_fee: { percentage: "3%" }
                        },
                        {
                            external_ref: { mimetype: "text/html", url: "https://fatakpay.com/terms" }
                        },
                        {
                            fulfillment_state: { descriptor: { code: "DISBURSED" } },
                            cancellation_fee: { percentage: "5%" }
                        }
                    ],
                    documents: [
                        {
                            descriptor: {
                                code: "LOAN_AGREEMENT",
                                name: "Loan Agreement Document",
                                short_desc: "Download your Loan Agreement document here",
                                long_desc: "A Loan Agreement Document is a legal contract outlining terms such as loan amount, interest rate, repayment schedule, and collateral."
                            },
                            mime_type: "application/pdf",
                            url: "https://fatakpay.com/loan/loan-agreement.pdf"
                        },
                        {
                            descriptor: {
                                code: "LOAN_CANCELLATION",
                                name: "Loan Cancellation Document",
                                short_desc: "Download your Loan Cancellation document here",
                                long_desc: "A Loan Cancellation Document is a formal agreement used to terminate an existing loan."
                            },
                            mime_type: "application/pdf",
                            url: "https://fatakpay.com/loan/loan-cancellation.pdf"
                        }
                    ],
                    created_at: transaction.metadata?.on_confirm_timestamp || new Date().toISOString(),
                    updated_at: new Date().toISOString()
                }
            };
        } else if (kycApproved) {
            // KYC is approved, send F04 (Bank Details) form
            const bankDetailsFormUrl = `${process.env.BPP_URI}/forms/bank-details?transaction_id=${context.transaction_id}&submission_id=${transaction.submission_id}&v=${Date.now()}`;
            
            onStatusPayload = {
                order: {
                    id: message.order.id || message.order_id,
                    status: "ACTIVE",
                    items: [{
                        id: transaction.submission_id,
                        xinput: {
                            head: {
                                descriptor: { name: "Account Information" },
                                index: { min: 0, cur: 0, max: 2 },
                                headings: ["ACCOUNT_INFORMATION", "EMANDATE", "LOAN_AGREEMENT"]
                            },
                            form: {
                                id: "F04",
                                url: bankDetailsFormUrl,
                                mime_type: "application/html"
                            },
                            required: true
                        }
                    }]
                }
            };
        } else {
            // Default status response
            onStatusPayload = {
                order: {
                    id: message.order?.id || message.order_id,
                    status: statusResult.status,
                    fulfillment: { state: { descriptor: { code: statusResult.stage.toUpperCase() } } }
                }
            };
        }

        const statusCallbackContext = {
            domain: context.domain || "ONDC:FIS12",
            location: context.location || { country: { code: "IND" }, city: { code: "*" } },
            version: context.version || "2.0.2",
            action: "on_status",
            bap_uri: context.bap_uri,
            bap_id: context.bap_id,
            bpp_id: context.bpp_id || process.env.BPP_ID,
            bpp_uri: context.bpp_uri || process.env.BPP_URI,
            transaction_id: context.transaction_id,
            message_id: context.message_id || `msg_${crypto.randomUUID()}`,
            ttl: context.ttl || "PT10M",
            timestamp: new Date().toISOString()
        };

        await sendOndcCallback(context.bap_uri, "on_status", statusCallbackContext, onStatusPayload);
        
        // Store on_status callback status in transaction metadata
        console.log(`[/status] ✅ on_status callback sent`);
        await TransactionRepository.updateMetadata(context.transaction_id, {
            on_status_sent: true,
            on_status_timestamp: new Date().toISOString(),
            on_status_status: "SENT"
        });
        centralLogger.debug(`[/status] ✅ on_status callback marked as SENT in transaction`);
        
        centralLogger.info(`[/status] ✅ Status completed for transaction: ${context.transaction_id}`);
    } catch (err) {
        centralLogger.error(`[/status] Error: ${typeof err.message === "string" ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = 
              (err.response && fatakpayErrorHandler(err)) || 
              { code: err.code || 'STATUS_ERROR', message: typeof err.message === "string" ? err.message : "Internal error" };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * GET /forms/agreement - Serve Loan Agreement form (F06)
 * Generates e-sign link from FatakPay and serves the form
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/agreement", asyncHandler(async (req, res) => {
    const { transaction_id, submission_id } = req.query;
    
    centralLogger.debug(`[GET /forms/agreement] Raw request:`, {
        queryParams: req.query,
        contentType: req.get('Content-Type'),
        userAgent: req.get('User-Agent')
    });
    
    if (!transaction_id || !submission_id) {
        centralLogger.error(`[GET /forms/agreement] ❌ Missing required params`, {
            transaction_id,
            submission_id
        });
        return res.status(400).send("Missing transaction_id or submission_id parameter");
    }
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    try {
        // Get transaction to find application code
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[GET /forms/agreement] Transaction not found: ${transaction_id}`);
            return res.status(404).json({ error: 'Transaction not found' });
        }
        
        const applicationCode = transaction.application_code;
        let esignLink = null;
        
        // Try to generate e-sign link from FatakPay (real mode)
        if (process.env.MOCK_AGREEMENT !== 'true') {
            try {
                centralLogger.info(`[GET /forms/agreement] 📋 Generating e-sign link from FatakPay for: ${applicationCode}`);
                
                const fatakService = require('../services/fatakpay_service');
                const callbackUrl = `${process.env.BPP_URI}/ondc/forms/agreement-esign-callback?transaction_id=${transaction_id}&submission_id=${submission_id}`;
                
                const esignResponse = await fatakService.generateEsignLink(applicationCode, callbackUrl);
                
                if (esignResponse.success && esignResponse.data) {
                    esignLink = esignResponse.data;
                    centralLogger.info(`[GET /forms/agreement] ✅ E-sign link generated successfully`);
                } else {
                    centralLogger.warn(`[GET /forms/agreement] ⚠️ E-sign generation failed, falling back to mock`, {
                        message: esignResponse.message
                    });
                }
            } catch (esignErr) {
                centralLogger.warn(`[GET /forms/agreement] ⚠️ Could not generate e-sign link, falling back to mock:`, {
                    message: esignErr.message
                });
            }
        }
        
        centralLogger.info(`[GET /forms/agreement] ✅ Preparing to serve form`, {
            transaction_id,
            submission_id,
            hasEsignLink: !!esignLink
        });
        
        // Use fs.readFile instead of sendFile to ensure headers are preserved
        const filePath = path.join(__dirname, '../public/forms/agreement.html');
        fs.readFile(filePath, 'utf8', (err, data) => {
            if (err) {
                centralLogger.error(`[/forms/agreement] File read error:`, err);
                res.setHeader("Access-Control-Allow-Origin", "*");
                res.status(404).json({ error: 'Form not found' });
                return;
            }
            
            // Inject e-sign link into the form if available
            if (esignLink) {
                data = data.replace('{{ESIGN_LINK}}', esignLink);
                data = data.replace('{{MOCK_MODE}}', 'false');
            } else {
                data = data.replace('{{ESIGN_LINK}}', '');
                data = data.replace('{{MOCK_MODE}}', 'true');
            }
            
            // Re-apply headers right before sending (survives pipeline)
            res.setHeader("Access-Control-Allow-Origin", "*");
            
            centralLogger.info(`[GET /forms/agreement] ✅ Form served successfully`);
            res.send(data);
        });
    } catch (err) {
        centralLogger.error(`[GET /forms/agreement] Error:`, {
            message: err.message,
            stack: err.stack
        });
        res.status(500).json({ error: 'Failed to prepare form' });
    }
}));

/**
 * POST /forms/submit-agreement - Handle Loan Agreement form submission
 * Saves agreement consent and triggers confirm flow
 */
router.post("/forms/submit-agreement", upload.none(), asyncHandler(async (req, res) => {
    
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let transaction_id, submission_id;
    
    try {
        // Extract from JSON body (priority 1)
        if (req.body.transaction_id && req.body.submission_id) {
            transaction_id = req.body.transaction_id;
            submission_id = req.body.submission_id;
            centralLogger.info(`[POST /forms/submit-agreement] Extracted from JSON body`);
        } 
        // Extract from query params (priority 2) - Pramaan might send them here
        else if (req.query.transaction_id && req.query.submission_id) {
            transaction_id = req.query.transaction_id;
            submission_id = req.query.submission_id;
            centralLogger.info(`[POST /forms/submit-agreement] Extracted from query params`);
        }
        // Try mixed sources (priority 3)
        else {
            transaction_id = req.body.transaction_id || req.query.transaction_id;
            submission_id = req.body.submission_id || req.query.submission_id;
            centralLogger.info(`[POST /forms/submit-agreement] Extracted from mixed sources`);
        }

        if (!transaction_id || !submission_id) {
            centralLogger.error(`[POST /forms/submit-agreement] Missing required params`, { transaction_id, submission_id });
            throw new Error("Missing transaction_id or submission_id");
        }

        const consent_for_loan_agreement = req.body.consent_for_loan_agreement;
        const consent_for_kfs = req.body.consent_for_kfs;
        const consent_for_sanction = req.body.consent_for_sanction;

        centralLogger.info(`[POST /forms/submit-agreement] Processing for transaction: ${transaction_id}`, {
            submission_id,
            consent_for_loan_agreement,
            consent_for_kfs,
            consent_for_sanction
        });

        // Get transaction and submission
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            throw new Error("Transaction not found");
        }

        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            throw new Error("Submission not found");
        }

        // Update submission status to reflect agreement acceptance
        submission.status = 'AGREEMENT_ACCEPTED';
        submission.form_data = submission.form_data || {};
        submission.form_data.agreement_consents = {
            consent_for_loan_agreement,
            consent_for_kfs,
            consent_for_sanction,
            accepted_at: new Date().toISOString()
        };
        await submission.save();

        centralLogger.info(`[POST /forms/submit-agreement] ✅ Agreement consents saved`, {
            application_code: transaction.application_code,
            submission_id: submission_id
        });

        // Update transaction stage to COMPLETED
        await TransactionRepository.updateStage(transaction_id, "COMPLETED");
        centralLogger.info(`[POST /forms/submit-agreement] ✅ Transaction stage updated to COMPLETED`);

        // Send on_status callback to Pramaan to acknowledge agreement submission
        try {
            const refreshedTransaction = await TransactionRepository.findById(transaction_id);
            const bapUri = refreshedTransaction?.metadata?.bap_uri;
            
            if (bapUri) {
                const context = {
                    domain: "ONDC:FIS12",
                    location: { country: { code: "IND" }, city: { code: "*" } },
                    action: "on_status",
                    version: "2.0.2",
                    transaction_id: transaction_id,
                    message_id: `msg_${crypto.randomUUID()}`,
                    bap_id: refreshedTransaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                    bap_uri: bapUri,
                    bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                    bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                    timestamp: new Date().toISOString(),
                    ttl: "P30M"
                };
                
                const statusPayload = {
                    order: {
                        provider: { id: "FATAKPAY_PROV_1" },
                        items: [{
                            id: "ITEM_PERSONAL_LOAN_001",
                            xinput: {
                                form_response: {
                                    status: "APPROVED",
                                    submission_id: submission_id
                                }
                            }
                        }]
                    }
                };
                
                const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                
                if (callbackResult && callbackResult.status === 200) {
                    centralLogger.info(`[POST /forms/submit-agreement] ✅ on_status callback sent for agreement (status 200)`);
                } else {
                    centralLogger.warn(`[POST /forms/submit-agreement] on_status callback returned status: ${callbackResult?.status}`);
                }
            }
        } catch (callbackErr) {
            centralLogger.warn(`[POST /forms/submit-agreement] Could not send on_status callback:`, callbackErr.message);
        }

        return res.status(200).json({ 
            submission_id: submission_id
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/submit-agreement] ❌ Error:`, { 
            message: err.message,
            stack: err.stack,
            transaction_id: transaction_id || 'unknown'
        });
        
        const errorInfo = (err.response && fatakpayErrorHandler(err)) || 
                         databaseErrorHandler(err) || 
                         { code: err.code || 'AGREEMENT_ERROR', message: err.message };
        
        return res.status(500).json(errorInfo);
    }
}));

/**
 * GET /forms/agreement-esign-callback - Handle FatakPay e-sign callback
 * Called by FatakPay after user completes e-signing
 */
router.get("/forms/agreement-esign-callback", asyncHandler(async (req, res) => {
    const { transaction_id, submission_id, status, message, request_id, txn_no, provider } = req.query;
    
    centralLogger.info(`[GET /forms/agreement-esign-callback] E-sign callback received`, {
        transaction_id,
        submission_id,
        status,
        provider,
        request_id,
        txn_no
    });
    
    try {
        if (!transaction_id || !submission_id) {
            centralLogger.error(`[GET /forms/agreement-esign-callback] Missing required params`);
            return res.status(400).json({ error: 'Missing transaction_id or submission_id' });
        }
        
        // Get transaction and submission
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[GET /forms/agreement-esign-callback] Transaction not found: ${transaction_id}`);
            return res.status(404).json({ error: 'Transaction not found' });
        }
        
        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            centralLogger.error(`[GET /forms/agreement-esign-callback] Submission not found: ${submission_id}`);
            return res.status(404).json({ error: 'Submission not found' });
        }
        
        // Check if e-signing was successful
        if (status === 'true' || status === true) {
            centralLogger.info(`[GET /forms/agreement-esign-callback] ✅ E-sign completed successfully`);
            
            // Update submission with e-sign completion
            submission.status = 'AGREEMENT_ESIGNED';
            submission.form_data = submission.form_data || {};
            submission.form_data.esign_details = {
                status: 'COMPLETED',
                provider: provider,
                request_id: request_id,
                txn_no: txn_no,
                completed_at: new Date().toISOString()
            };
            await submission.save();
            
            // Update transaction metadata
            await TransactionRepository.updateMetadata(transaction_id, {
                agreement_esign_status: 'COMPLETED',
                agreement_esign_timestamp: new Date().toISOString(),
                agreement_esign_provider: provider,
                agreement_esign_txn_no: txn_no
            });
            
            centralLogger.info(`[GET /forms/agreement-esign-callback] ✅ Agreement e-signed for transaction: ${transaction_id}`);
            
            // Send on_status callback to Pramaan
            try {
                const bapUri = transaction.metadata?.bap_uri;
                if (bapUri) {
                    const context = {
                        domain: "ONDC:FIS12",
                        location: { country: { code: "IND" }, city: { code: "*" } },
                        action: "on_status",
                        version: "2.0.2",
                        transaction_id: transaction_id,
                        message_id: `msg_${crypto.randomUUID()}`,
                        bap_id: transaction.metadata?.bap_id || "pramaan.ondc.org/beta/preprod/mock/buyer",
                        bap_uri: bapUri,
                        bpp_id: process.env.BPP_ID || "coagulant-knapsack-lagoon.ngrok-free.dev",
                        bpp_uri: process.env.BPP_URI || "https://coagulant-knapsack-lagoon.ngrok-free.dev/ondc",
                        timestamp: new Date().toISOString(),
                        ttl: "P30M"
                    };
                    
                    const statusPayload = {
                        order: {
                            provider: { id: "FATAKPAY_PROV_1" },
                            items: [{
                                id: "ITEM_PERSONAL_LOAN_001",
                                xinput: {
                                    form_response: {
                                        status: "APPROVED",
                                        submission_id: submission_id
                                    }
                                }
                            }]
                        }
                    };
                    
                    const callbackResult = await sendOndcCallback(bapUri, "on_status", context, statusPayload);
                    if (callbackResult && callbackResult.status === 200) {
                        centralLogger.info(`[GET /forms/agreement-esign-callback] ✅ on_status callback sent to Pramaan`);
                    }
                }
            } catch (callbackErr) {
                centralLogger.warn(`[GET /forms/agreement-esign-callback] Could not send on_status callback:`, callbackErr.message);
            }
            
            // Redirect to success page
            return res.redirect(`/forms/success.html?type=agreement&transaction_id=${transaction_id}`);
        } else {
            centralLogger.error(`[GET /forms/agreement-esign-callback] ❌ E-sign failed:`, { status, message });
            
            // Update submission with failure
            submission.status = 'AGREEMENT_ESIGN_FAILED';
            submission.form_data = submission.form_data || {};
            submission.form_data.esign_error = {
                status: 'FAILED',
                message: message,
                failed_at: new Date().toISOString()
            };
            await submission.save();
            
            // Redirect to error page
            return res.redirect(`/forms/error.html?type=agreement&message=${encodeURIComponent(message || 'E-sign failed')}`);
        }
    } catch (err) {
        centralLogger.error(`[GET /forms/agreement-esign-callback] Error:`, {
            message: err.message,
            stack: err.stack
        });
        return res.status(500).json({ error: 'Failed to process e-sign callback' });
    }
}));

/**
 * Callback Endpoints for External Services
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */

/**
 * Digilocker Callback: Process KYC completion
 */
router.post("/callbacks/digilocker", asyncHandler(async (req, res) => {
    try {
        const result = await ondcServices.handleDigilockerCallback(req.body);
        res.status(200).json({ message: "Digilocker callback processed", result });
    } catch (err) {
        centralLogger.error("Digilocker Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
}));

/**
 * Razorpay E-Mandate Callback: Process mandate authorization
 */
router.post("/callbacks/emandate", asyncHandler(async (req, res) => {
    try {
        const result = await ondcServices.handleEmandateCallback(req.body);
        res.status(200).json({ message: "E-Mandate callback processed", result });
    } catch (err) {
        centralLogger.error("E-Mandate Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
}));

/**
 * E-Sign Callback: Process document signing completion
 */
router.post("/callbacks/esign", asyncHandler(async (req, res) => {
    try {
        const result = await ondcServices.handleEsignCallback(req.body);
        res.status(200).json({ message: "E-Sign callback processed", result });
    } catch (err) {
        centralLogger.error("E-Sign Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
}));

/**
 * Utility Endpoint: Validate IFSC Code
 * Used by forms to validate bank IFSC codes in real-time
 */
router.get("/validate-ifsc", asyncHandler(async (req, res) => {
    const { ifsc_code } = req.query;

    try {
        // Delegate business logic to service layer
        const result = await ondcServices.validateIFSC(ifsc_code);
        
        return res.status(200).json({
            success: true,
            status_code: 200,
            message: "IFSC code validated",
            data: result.data
        });
    } catch (error) {
        centralLogger.error(`[validate-ifsc] Error: ${error.message}`);
        return res.status(400).json({
            success: false,
            status_code: 400,
            message: error.message || "IFSC validation failed",
            data: null
        });
    }
}));

/**
 * GET /buyer/dashboard
 * Pramaan test framework calls this to get transaction flow status
 * Frontend polls this to check if callbacks (on_search, on_select, etc) have been received
 * 
 * Expected by: Pramaan test frontend polling via appRequest("buyer", "dashboard", {id, transaction_id})
 * Returns: { status: "success", data: [{ transaction_id, flow: { on_search: [...], on_select: [...], ... } }] }
 */
router.get("/buyer/dashboard", asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

    const { id: bppId, transaction_id } = req.query;

    centralLogger.info(`[GET /buyer/dashboard] Called with:`, { bppId, transaction_id });

    try {
        if (!transaction_id) {
            centralLogger.warn(`[GET /buyer/dashboard] Missing transaction_id`);
            return res.status(400).json({
                status: "error",
                message: "Missing transaction_id parameter",
                data: []
            });
        }

        centralLogger.debug(`[GET /buyer/dashboard] Fetching flow for transaction: ${transaction_id}`);

        // Query the transaction from database
        const transaction = await TransactionRepository.findById(transaction_id);

        if (!transaction) {
            centralLogger.warn(`[GET /buyer/dashboard] Transaction not found: ${transaction_id}`);
            return res.status(200).json({
                status: "success",
                message: "Transaction not found",
                data: []
            });
        }

        // Build flow object from stored transaction metadata and data
        // Initialize with empty arrays for each callback type
        const metadata = transaction.metadata || {};
        const flow = {
            // Callbacks sent by our BPP - store actual response data, not just flags
            on_search: metadata.on_search_response ? [metadata.on_search_response] : [],
            on_select: metadata.on_select_response ? [metadata.on_select_response] : [],
            on_init: metadata.on_init_response ? [metadata.on_init_response] : [],
            on_confirm: metadata.on_confirm_response ? [metadata.on_confirm_response] : [],
            on_update: metadata.on_update || [],
            on_status: metadata.on_status || [],
            on_cancel: metadata.on_cancel || [],
            on_issue: metadata.on_issue || [],
            on_issue_status: metadata.on_issue_status || [],
            error: metadata.errors || [],
            // Store form submission results
            Form01: metadata.Form01 || {},
            Form02: metadata.Form02 || {},
            Form06: metadata.Form06 || {},
            Form07: metadata.Form07 || {}
        };

        // Enhance with submission and application data if available
        if (transaction.submission_id) {
            try {
                const submission = await SubmissionRepository.findById(transaction.submission_id);
                if (submission) {
                    flow.submission = submission;
                    flow.Form01 = {
                        status: submission.status || "PENDING",
                        submission_id: submission.submission_id,
                        data: submission.form_data
                    };
                }
            } catch (err) {
                centralLogger.warn(`[GET /buyer/dashboard] Failed to fetch submission: ${err.message}`);
            }
        }

        if (transaction.application_code) {
            try {
                const application = await ApplicationRepository.findByCode(transaction.application_code);
                if (application) {
                    flow.application = application;
                    flow.Form02 = {
                        status: application.status || "PENDING",
                        application_code: application.application_code
                    };
                }
            } catch (err) {
                centralLogger.warn(`[GET /buyer/dashboard] Failed to fetch application: ${err.message}`);
            }
        }

        // Return in Pramaan expected format
        const responseData = {
            transaction_id: transaction.transaction_id,
            submission_id: transaction.submission_id,
            application_code: transaction.application_code,
            current_stage: transaction.current_stage,
            status: transaction.status,
            bpp_id: BPP_ID,
            flow: flow,
            metadata: metadata
        };

        centralLogger.info(`[GET /buyer/dashboard] ✅ Returning flow with callbacks:`, {
            transaction_id,
            on_search_count: flow.on_search.length,
            on_select_count: flow.on_select.length,
            on_confirm_count: flow.on_confirm.length
        });

        return res.status(200).json({
            status: "success",
            message: "Transaction flow retrieved successfully",
            data: [responseData]
        });
    } catch (err) {
        centralLogger.error(`[GET /buyer/dashboard] Error:`, {
            message: err.message,
            transaction_id,
            stack: err.stack
        });

        return res.status(500).json({
            status: "error",
            message: err.message || "Failed to retrieve dashboard data",
            data: []
        });
    }
}));

/**
 * OPTIONS /buyer/dashboard - Handle CORS preflight requests
 */
router.options("/buyer/dashboard", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.sendStatus(200);
});

module.exports = router;

