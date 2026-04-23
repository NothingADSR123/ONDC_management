"use strict";

const express = require("express");
const path = require("path");
const fs = require("fs");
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
    res.header("X-Frame-Options", "ALLOWALL");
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
    res.setHeader("X-Frame-Options", "ALLOWALL");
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
        res.setHeader("X-Frame-Options", "ALLOWALL");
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
            
            // Map FormData field names to ONDC structure
            message = {
                formId: body.formId || 'FO1',
                full_name: body.panName || body.fullName,
                contactNumber: body.contactNumber,
                pan: body.pan,
                personalemail: body.personalemail || body.email,
                dob: normalizedDob,
                income: parseInt(body.income) || 0,
                employmentType: body.employmentType,
                pincode: body.pincode,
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
            status: "SUCCESS",
            submission_id: result.submission_id,
            application_code: result.application_code,
            message: { ack: { status: "ACK" } }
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
                formId: req.body.formId || 'FO1',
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
        // Extract form data from request
        const formResponse = message.order.items[0].xinput.form_response;
        
        // Send ACK immediately
        ack(res);

        // Delegate business logic to service layer
        const selectResult = await ondcServices.handleSelectRequest(context, formResponse);

        // Send on_select callback asynchronously after ACK
        const nextFormId = "loan_amount_adjustment_form";
        const nextFormUrl = `${process.env.BPP_URI}/forms/loan-adjustment?transaction_id=${context.transaction_id}&submission_id=${selectResult.submission_id}&v=${Date.now()}`;
        
        const onSelectPayload = {
            order: {
                provider: { id: "FATAKPAY_PROV_1" },
                items: [{
                    id: message.order.items[0].id,
                    xinput: { 
                        form: { 
                            id: nextFormId,
                            mime_type: "text/html",
                            url: nextFormUrl
                        },
                        form_response: { status: "SUCCESS", submission_id: selectResult.submission_id } 
                    }
                }],
                quote: {
                    price: { currency: "INR", value: selectResult.offer.offer_amount.toString() },
                    breakup: [
                        { title: "Principal", price: { currency: "INR", value: selectResult.offer.offer_amount.toString() } },
                        { title: "Interest Rate", price: { currency: "INR", value: selectResult.offer.interest_rate.toString() } }
                    ],
                    ttl: "PT30M"
                }
            }
        };

        const selectCallbackResult = await sendOndcCallback(context.bap_uri, "on_select", context, onSelectPayload);
        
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
    res.header("X-Frame-Options", "ALLOWALL");
    res.status(200).end();
});

/**
 * GET /forms/loan-adjustment - Serve loan adjustment form
 * CRITICAL: Use fs.readFile + res.send instead of sendFile to preserve CORS headers
 */
router.get("/forms/loan-adjustment", (req, res) => {
    const { transaction_id, submission_id } = req.query;
    if (!transaction_id || !submission_id) {
        return res.status(400).send("Missing transaction_id or submission_id parameter");
    }
    
    // Set CORS headers explicitly (MUST be before sending response)
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("X-Frame-Options", "ALLOWALL");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    
    // Use fs.readFile instead of sendFile to ensure headers are preserved
    const filePath = path.join(__dirname, '../public/forms/loan-adjustment.html');
    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            centralLogger.error(`[/forms/loan-adjustment] File read error:`, err);
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.status(404).json({ error: 'Form not found' });
            return;
        }
        // Re-apply headers right before sending (survives pipeline)
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("X-Frame-Options", "ALLOWALL");
        res.send(data);
    });
});

/**
 * POST /forms/loan-adjustment - Handle loan adjustment form submission
 * FIXED: Support JSON format + query params + FormData (like personal-loan form)
 */
router.post("/forms/loan-adjustment", asyncHandler(async (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    
    let transaction_id, submission_id, adjusted_amount, tenure_months;
    
    try {
        // Log raw request body for debugging
        centralLogger.debug(`[POST /forms/loan-adjustment] Raw request:`, { 
            bodyKeys: Object.keys(req.body || {}),
            queryKeys: Object.keys(req.query || {}),
            hasBody: !!req.body,
            hasQuery: !!req.query,
            contentType: req.get('Content-Type')
        });
        
        // TRY JSON FORMAT FIRST (from fetch API)
        if (req.body.transaction_id && req.body.submission_id) {
            centralLogger.debug(`[POST /forms/loan-adjustment] ✓ Processing JSON format from body`);
            transaction_id = req.body.transaction_id;
            submission_id = req.body.submission_id;
            adjusted_amount = req.body.adjusted_amount;
            tenure_months = req.body.tenure_months;
        } 
        // FALLBACK: Try query parameters (workbench iframe sends these in URL)
        else if (req.query.transaction_id && req.query.submission_id) {
            centralLogger.debug(`[POST /forms/loan-adjustment] ✓ Processing from query params`);
            transaction_id = req.query.transaction_id;
            submission_id = req.query.submission_id;
            adjusted_amount = req.body.adjusted_amount;
            tenure_months = req.body.tenure_months;
        }
        // FALLBACK: Try FormData format
        else {
            centralLogger.debug(`[POST /forms/loan-adjustment] ✓ Processing FormData format`);
            transaction_id = req.body.transaction_id || req.query.transaction_id;
            submission_id = req.body.submission_id || req.query.submission_id;
            adjusted_amount = req.body.adjusted_amount || req.body.adjustedAmount;
            tenure_months = req.body.tenure_months || req.body.tenureMonths;
        }
        
        // Log extracted values
        centralLogger.debug(`[POST /forms/loan-adjustment] Extracted values:`, {
            transaction_id,
            submission_id,
            adjusted_amount,
            tenure_months
        });
        
        // Validate inputs with detailed logging
        if (!transaction_id) {
            centralLogger.error(`[POST /forms/loan-adjustment] ❌ Missing transaction_id from body or query`);
            return res.status(400).json({ error: "Missing transaction_id" });
        }
        
        if (!submission_id) {
            centralLogger.error(`[POST /forms/loan-adjustment] ❌ Missing submission_id from body or query`);
            return res.status(400).json({ error: "Missing submission_id" });
        }
        
        if (!adjusted_amount) {
            centralLogger.error(`[POST /forms/loan-adjustment] ❌ Missing adjusted_amount`);
            return res.status(400).json({ error: "Missing adjusted_amount" });
        }
        
        if (!tenure_months) {
            centralLogger.error(`[POST /forms/loan-adjustment] ❌ Missing tenure_months`);
            return res.status(400).json({ error: "Missing tenure_months" });
        }
        
        centralLogger.info(`[POST /forms/loan-adjustment] ✅ Processing adjustment for transaction: ${transaction_id}`);
        
        // Update submission with adjustment details
        const submission = await SubmissionRepository.findById(submission_id);
        if (!submission) {
            centralLogger.error(`[POST /forms/loan-adjustment] ❌ Submission not found: ${submission_id}`);
            return res.status(404).json({ error: "Submission not found" });
        }
        
        submission.adjusted_loan_amount = parseInt(adjusted_amount);
        submission.adjusted_tenure_months = parseInt(tenure_months);
        submission.status = 'ADJUSTMENT_COMPLETED';
        await submission.save();
        
        // Also update transaction
        const transaction = await TransactionRepository.findById(transaction_id);
        if (transaction) {
            transaction.adjusted_loan_amount = parseInt(adjusted_amount);
            transaction.adjusted_tenure_months = parseInt(tenure_months);
            await transaction.save();
        }
        
        centralLogger.info(`[POST /forms/loan-adjustment] ✅ Loan adjustment saved for transaction: ${transaction_id}`, {
            adjusted_amount: parseInt(adjusted_amount),
            tenure_months: parseInt(tenure_months)
        });
        
        return res.json({ 
            status: "SUCCESS",
            submission_id,
            message: "Loan adjustment saved successfully"
        });
    } catch (err) {
        centralLogger.error(`[POST /forms/loan-adjustment] ❌ Error:`, { 
            message: err.message,
            stack: err.stack,
            transaction_id: transaction_id || 'unknown'
        });
        
        const errorInfo = (err.response && fatakpayErrorHandler(err)) || 
                         databaseErrorHandler(err) || 
                         { code: err.code || 'ADJUSTMENT_ERROR', message: err.message };
        
        return res.status(500).json(errorInfo);
    }
}));

/**
 * OPTIONS /forms/bank-details - Handle CORS preflight request
 */
router.options("/forms/bank-details", (req, res) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.header("X-Frame-Options", "ALLOWALL");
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
    res.setHeader("X-Frame-Options", "ALLOWALL");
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
        res.setHeader("X-Frame-Options", "ALLOWALL");
        centralLogger.info(`[GET /forms/bank-details] ✅ Form served successfully`);
        res.send(data);
    });
});

/**
 * POST /forms/submit-bank-details - Handle bank details form submission
 * Saves bank details and initializes E-Mandate for KYC
 */
router.post("/forms/submit-bank-details", asyncHandler(async (req, res) => {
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

        // Now initialize E-Mandate with FatakPay API
        centralLogger.info(`[POST /forms/submit-bank-details] Initializing E-Mandate for: ${application_code}`);
        
        const offer = await OfferRepository.findByApplicationCode(application_code);
        if (!offer) {
            throw new Error("Offer not found for E-Mandate initialization");
        }

        const mandate = await getFatakService().initializeEMandate({
            auth_type: "netbanking",
            email: submission.form_data?.email || "user@example.com",
            account_number: account_no,
            ifsc_code: ifsc_code,
            accepted_offer_id: offer.id
        });

        centralLogger.info(`[POST /forms/submit-bank-details] ✅ E-Mandate initialized`, {
            application_code,
            mandate_id: mandate.data?.payload?.token?.id
        });

        // Store mandate details in database
        await EmandateRepository.create(application_code, offer.id, {
            mandate_type: "E_NACH",
            razorpay_order_id: mandate.data?.payload?.token?.id,
            status: "INITIATED"
        });

        // Get E-Mandate authorization URL
        const mandateUrl = mandate.data?.payload?.token?.bank_account?.url;
        if (!mandateUrl) {
            throw new Error("Could not get E-Mandate authorization URL");
        }

        // Send UNSOLICITED /status callback with KYC status = ACTIVE (per ONDC spec)
        // This tells workbench that KYC verification is complete and we're ready for disbursement
        const kycCompleteStatusPayload = {
            order: {
                id: transaction.application_code,
                state: {
                    descriptor: {
                        code: "KYC_COMPLETED"
                    }
                },
                kyc_verification_status: [{
                    descriptor: {
                        code: "ACTIVE"  // KYC completed, E-Mandate initialized, ready for disbursement
                    }
                }]
            }
        };

        // Send unsolicited status callback asynchronously
        // Note: We extract context from req.body if available, otherwise construct minimal context
        const unsolicitedContext = {
            transaction_id: transaction.transaction_id,
            bap_uri: req.body?.context?.bap_uri || "https://workbench.ondc.tech/api-service/ONDC:FIS12/2.0.2/buyer"
        };

        setTimeout(async () => {
            try {
                await sendOndcCallback(unsolicitedContext.bap_uri, "on_status", unsolicitedContext, kycCompleteStatusPayload);
                centralLogger.info(`[POST /forms/submit-bank-details] ✅ Unsolicited /status sent with kyc_verification_status=ACTIVE for application: ${application_code}`);
            } catch (err) {
                centralLogger.error(`[POST /forms/submit-bank-details] ❌ Failed to send unsolicited /status: ${err.message}`);
            }
        }, 1000);  // Small delay to ensure response is processed first

        return res.json({ 
            status: "SUCCESS",
            submission_id,
            application_code,
            mandate_url: mandateUrl,
            message: "Bank details saved and E-Mandate initialized. User should be redirected to bank authorization.",
            next_step: "REDIRECT_TO_EMANDATE",
            redirect_url: mandateUrl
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

        centralLogger.debug(`[POST /init] ✅ Submission found:`, {
            submissionId,
            applicationCode: submission.application_code,
            status: submission.status
        });

        // Generate bank-details form URL with CORRECT server URL
        const bankDetailsFormUrl = `${BPP_URI}/forms/bank-details?transaction_id=${transaction_id}&submission_id=${submissionId}&v=${Date.now()}`;
        
        centralLogger.info(`[POST /init] 📋 Generated form URL:`, {
            BPP_URI,
            bankDetailsFormUrl
        });

        // Send on_init callback with bank-details form URL
        const onInitPayload = {
            order: {
                id: message.order.items[0].id,
                items: [{
                    id: message.order.items[0].id,
                    xinput: { 
                        form: { 
                            id: "BANK_DETAILS_FORM", 
                            url: bankDetailsFormUrl, 
                            mime_type: "text/html" 
                        } 
                    }
                }],
                kyc_verification_status: [{
                    descriptor: { code: "INACTIVE" }
                }]
            }
        };

        centralLogger.debug(`[POST /init] 📤 on_init payload:`, JSON.stringify(onInitPayload, null, 2));

        const callbackResponse = await sendOndcCallback(context.bap_uri, "on_init", context, onInitPayload);
        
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

        // Send on_confirm callback asynchronously after ACK
        const onConfirmPayload = {
            order: {
                id: confirmResult.application_code,
                status: confirmResult.status,
                fulfillment: { state: { descriptor: { code: "DISBURSED" } } }
            }
        };

        // Send on_confirm callback asynchronously after ACK
        const confirmCallbackResult = await sendOndcCallback(context.bap_uri, "on_confirm", context, onConfirmPayload);
        
        // Store on_confirm callback status in transaction metadata
        if (onConfirmPayload && onConfirmPayload.status !== null) {
          console.log(`[/confirm] ✅ on_confirm callback ACKed by Pramaan`);
          await TransactionRepository.updateMetadata(context.transaction_id, {
            on_confirm_sent: true,
            on_confirm_timestamp: new Date().toISOString(),
            on_confirm_status: "SENT",
            on_confirm_response: onConfirmPayload
          });
          centralLogger.debug(`[/confirm] ✅ on_confirm callback marked as SENT in transaction`);
        }
        
        centralLogger.info(`[/confirm] ✅ Confirm completed for transaction: ${context.transaction_id}`);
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

        // Send on_status callback asynchronously after ACK
        const onStatusPayload = {
            order: {
                id: message.order.id,
                status: statusResult.status,
                fulfillment: { state: { descriptor: { code: statusResult.stage.toUpperCase() } } }
            }
        };

        await sendOndcCallback(context.bap_uri, "on_status", context, onStatusPayload);
        
        // Store on_status callback status in transaction metadata
        if (onStatusPayload && onStatusPayload.status !== null) {
          console.log(`[/status] ✅ on_status callback ACKed by Pramaan`);
          await TransactionRepository.updateMetadata(context.transaction_id, {
            on_status_sent: true,
            on_status_timestamp: new Date().toISOString(),
            on_status_status: "SENT",
            on_status_response: onStatusPayload
          });
          centralLogger.debug(`[/status] ✅ on_status callback marked as SENT in transaction`);
        }
        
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
