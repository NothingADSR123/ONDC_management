"use strict";

const express = require("express");
const path = require("path");
require("dotenv").config();
const axios = require("axios");
const crypto = require("crypto");
// Lazy load service to avoid circular dependencies and initialization issues
// const fatakService = require("../services/fatakpay_service");
const { createAuthHeaders } = require("../helpers/ondc_auth");
const TransactionRepository = require("../repository/TransactionRepository");
const SubmissionRepository = require("../repository/SubmissionRepository");
const ApplicationRepository = require("../repository/ApplicationRepository");
const OfferRepository = require("../repository/OfferRepository");
const BankDetailsRepository = require("../repository/BankDetailsRepository");
const EmandateRepository = require("../repository/EmandateRepository");
const { validateLeadForm, validateBankForm, validateConsentForm } = require("../middleware/validators");
const { handleDigilockerCallback, handleEmandateCallback, handleEsignCallback } = require("../helpers/callbackHandlers");
const { 
  asyncHandler, 
  sendOndcNack, 
  validateOndcRequest,
  fatakpayErrorHandler,
  databaseErrorHandler 
} = require("../middleware/errorHandler");
const centralLogger = require('../config/logs-config');

const router = express.Router();
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

// Lazy load FatakPay service to avoid initialization issues
const getFatakService = () => {
  return require("../services/fatakpay_service");
};

const BPP_ID = process.env.BPP_ID;
const BPP_URI = process.env.BPP_URI;

/**
 * Steps 1 & 2: /search & /on_search
 * BPP provides the catalog and the URL for the first form.
 */
router.post("/search", validateOndcRequest, asyncHandler(async (req, res) => {
    const searchReq = req.body;
    ack(res);

    const { transaction_id, message_id, bap_id, bap_uri } = searchReq.context;
    
    try {
      // Create transaction in database
      const dbTransaction = await TransactionRepository.create(transaction_id, {
        submission_id: null,
        application_code: null,
        current_stage: 'INITIATED',
        status: 'PENDING'
      });

      const onSearchPayload = {
        context: {
          domain: "ONDC:FIS12",
          action: "on_search",
          version: "2.0.3",
          transaction_id,
          message_id,
          bap_id,
          bap_uri,
          bpp_id: BPP_ID,
          bpp_uri: BPP_URI,
          timestamp: new Date().toISOString(),
          ttl: "PT15M"
        },
        message: {
          catalog: {
            descriptor: { name: "FatakPay Loan Catalog" },
            providers: [{
              id: "FATAKPAY_PROV_1",
              descriptor: { name: "FatakPay" },
              items: [{
                id: "ITEM_PERSONAL_LOAN_001",
                descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                xinput: {
                  form: {
                    id: "lead_form",
                    mime_type: "text/html",
                    url: `${BPP_URI}/forms/personal-loan?transaction_id=${transaction_id}`
                  },
                  required: true
                }
              }]
            }]
          }
        }
      };

      await sendOndcCallback(bap_uri, "on_search", onSearchPayload);
      centralLogger.info(`[/search] Transaction created: ${transaction_id}`);
    } catch (err) {
      centralLogger.error(`[/search] Error: ${err.message}`);
      const errorInfo = (err.response && fatakpayErrorHandler(err)) || { code: 'SEARCH_ERROR', message: err.message };
      throw errorInfo;
    }
}));

/**
 * GET /forms/personal-loan - Serve the loan application form
 */
router.get("/forms/personal-loan", (req, res) => {
    const { transaction_id } = req.query;
    if (!transaction_id) {
        return res.status(400).send("Missing transaction_id parameter");
    }
    res.sendFile(path.join(__dirname, '../public/forms/loan-amount.html'));
});

/**
 * Steps 3, 6, 9, 12, 15, 18: Form Submissions
 * Transitions the borrower through the journey stages.
 */
router.post("/forms/submit", asyncHandler(async (req, res) => {
const { context, message } = req.body;
const { transaction_id, message_id } = context;
    const { formId, old_submission_id } = message;
    const submission_id = `SUB_${crypto.randomUUID()}`;
    
    let appCode = null;
    
    try {
        centralLogger.info(`[/forms/submit] Received ${formId} for transaction: ${transaction_id}`);
        centralLogger.info("[/forms/submit] Generating FatakPay token...");
        await getFatakService().generateToken();
        centralLogger.info("[/forms/submit] ✅ Token generated, proceeding...");

        // Get transaction from database
        centralLogger.info(`[/forms/submit] Looking up transaction: ${transaction_id}`);
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[/forms/submit] Transaction not found: ${transaction_id}`);
            return sendOndcNack(res, 'INVALID_TRANSACTION', 'Transaction not found');
        }
        centralLogger.info(`[/forms/submit] ✅ Transaction found`);

        if (formId === "lead_form") {
            centralLogger.info("[/forms/submit] Processing lead_form...");
            
            // Validate lead form
            const validation = validateLeadForm(message);
            if (!validation.valid) {
                centralLogger.error("[/forms/submit] Validation failed:", validation.errors);
                return sendOndcNack(res, 'VALIDATION_ERROR', validation.errors.join('; '));
            }
            centralLogger.info("[/forms/submit] ✅ Lead form validation passed");
            centralLogger.info("[/forms/submit] ✅ Lead form validation passed");

            const lead = await getFatakService().leadPunch({
                mobile: message.contactNumber,
                first_name: message.full_name.split(' ')[0],
                last_name: message.full_name.split(' ')[1] || 'User',
                pan: message.pan,
                email: message.personalemail,
                user_entered_pincode: message.pincode,
                dob: message.dob,
                employment_type_id: message.employmentType === 'salaried' ? 'Salaried' : 'Self Employed',
                monthly_income: message.income,
                type_of_residence: 1,
                preferred_loan_amount: 1,
                loan_purpose: 5,
                product_id: "285",
                product_type: "EMI",
                consent_for_cibil_and_ckyc: "True",
                company_name: message.company_name || 'N/A'
            });
            
            centralLogger.info("[/forms/submit] ✅ Lead punch successful, creating database records...");

            appCode = lead.data.application_code;

            // Save to database
            await SubmissionRepository.create(submission_id, {
                transaction_id,
                form_type: 'lead_form',
                form_data: {
                    contactNumber: message.contactNumber,
                    full_name: message.full_name,
                    pan: message.pan,
                    email: message.personalemail,
                    dob: message.dob,
                    income: message.income,
                    employmentType: message.employmentType,
                    pincode: message.pincode
                }
            });

            await ApplicationRepository.create(appCode, {
                transaction_id,
                mobile: message.contactNumber,
                pan: message.pan,
                email: message.personalemail,
                first_name: message.full_name.split(' ')[0],
                last_name: message.full_name.split(' ')[1] || 'User',
                dob: message.dob
            });

            await TransactionRepository.updateApplicationCode(transaction_id, appCode);
            centralLogger.info(`[lead_form] Application created: ${appCode}`);
        }
        else if (formId === "kyc_form") {
            const application = await ApplicationRepository.findByCode(transaction.application_code);
            if (!application) {
                return sendOndcNack(res, 'INVALID_APPLICATION', 'Application not found');
            }

            await SubmissionRepository.create(submission_id, {
                transaction_id,
                form_type: 'kyc_form',
                form_data: {
                    kyc_status: 'PENDING',
                    kyc_provider: 'digilocker'
                }
            });

            await TransactionRepository.updateStage(transaction_id, 'INIT');
            centralLogger.info(`[kyc_form] KYC initiated for: ${transaction.application_code}`);
        }
        else if (formId === "loan_customization") {
            const application = await ApplicationRepository.findByCode(transaction.application_code);
            if (!application) {
                return sendOndcNack(res, 'INVALID_APPLICATION', 'Application not found');
            }

            const terms = await getFatakService().getProposedLoan(transaction.application_code);

            await SubmissionRepository.create(submission_id, {
                transaction_id,
                form_type: 'loan_customization',
                form_data: {
                    offer_amount: terms.data.offer_amount,
                    interest_rate: terms.data.interest_rate,
                    tenure_months: terms.data.tenure_months
                }
            });

            await OfferRepository.create(
                `OFFER_${crypto.randomUUID()}`,
                {
                    application_code: transaction.application_code,
                    ...terms.data
                }
            );
            centralLogger.info(`[loan_customization] Offer created for: ${transaction.application_code}`);
        }
        else if (formId === "bank_details") {
            // Validate bank form
            const validation = validateBankForm(message);
            if (!validation.valid) {
                return sendOndcNack(res, 'VALIDATION_ERROR', validation.errors.join('; '));
            }

            const application = await ApplicationRepository.findByCode(transaction.application_code);
            if (!application) {
                return sendOndcNack(res, 'INVALID_APPLICATION', 'Application not found');
            }

            await getFatakService().verifyIFSC(message.ifsc);
            await getFatakService().saveAdditionalDetails({
                application_code: transaction.application_code,
                bank_details: {
                    account_no: message.account_no,
                    confirm_account_no: message.account_no,
                    bank_name: message.bank_name,
                    account_type: "Savings",
                    ifsc_code: message.ifsc
                },
                nominee_details: { name: "Family", mobile: "9876543210", relationship: "Father" },
                address_details: { address_1: "Main St", city: "City", pincode: "400001", state: "State", confirm_address: true }
            });

            await BankDetailsRepository.create(transaction.application_code, {
                account_no: message.account_no,
                ifsc_code: message.ifsc,
                bank_name: message.bank_name,
                account_type: 'Savings'
            });

            await TransactionRepository.updateStage(transaction_id, 'SELECT');
            centralLogger.info(`[bank_details] Bank verified for: ${transaction.application_code}`);
        } else {
            return sendOndcNack(res, 'INVALID_FORM', `Unknown form ID: ${formId}`);
        }

        centralLogger.info(`[/forms/submit] ✅ Form processing complete for: ${formId}`);
        if (appCode) {
            centralLogger.info(`[/forms/submit] Application Code: ${appCode}, Submission ID: ${submission_id}`);
        }
        
        // Return response with submission and application details
        return res.status(200).json({
            message: { ack: { status: "ACK" } },
            submission_id: submission_id,
            application_code: appCode
        });
    } catch (err) {
        centralLogger.error(`[/forms/submit] ❌ Error occurred:`, {
            message: err.message,
            formId: formId,
            timestamp: new Date().toISOString()
        });
        
        if (err.response) {
            centralLogger.error(`[/forms/submit] API Response Status: ${err.response.status}`);
            centralLogger.error(`[/forms/submit] API Response Data:`, JSON.stringify(err.response.data, null, 2));
        }
        
        const errorInfo = fatakpayErrorHandler(err) || databaseErrorHandler(err) || { code: 'FORM_ERROR', message: err.message };
        centralLogger.error(`[/forms/submit] Returning NACK:`, errorInfo);
        return sendOndcNack(res, errorInfo.code, errorInfo.message);
    }
}));

/**
 * Steps 4, 5, 7, 8: /select & /on_select
 * BPP validates the form submission and returns the loan offer.
 */
router.post("/select", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    const { transaction_id } = context;
    
    try {
        // Extract form data sent by Workbench
        const formResponse = message.order.items[0].xinput.form_response;
        
        // Validate transaction exists
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[/select] Transaction not found: ${transaction_id}`);
            return sendOndcNack(res, 'INVALID_TRANSACTION', 'Transaction not found');
        }

        centralLogger.info(`[/select] Creating new submission from form data...`);
        centralLogger.info(`[/select] Generating FatakPay token...`);
        await getFatakService().generateToken();
        centralLogger.info(`[/select] ✅ Token generated, proceeding with lead punch...`);

        // Call FatakPay API to create application
        const leadResult = await getFatakService().leadPunch({
            mobile: formResponse.contact_number,
            first_name: formResponse.full_name.split(' ')[0],
            last_name: formResponse.full_name.split(' ').slice(1).join(' ') || 'User',
            pan: formResponse.pan,
            email: formResponse.email,
            user_entered_pincode: formResponse.pincode,
            dob: formResponse.dob,
            employment_type_id: formResponse.employment_type === 'salaried' ? 'Salaried' : 'Self Employed',
            monthly_income: parseInt(formResponse.monthly_income) || 0,
            type_of_residence: 1,
            preferred_loan_amount: parseInt(formResponse.loan_amount) || 0,
            loan_purpose: 5,
            product_id: "285",
            product_type: "EMI",
            consent_for_cibil_and_ckyc: "True",
            company_name: 'N/A'
        });

        const applicationCode = leadResult.data.application_code;
        centralLogger.info(`[/select] ✅ Lead punch successful, application code: ${applicationCode}`);

        // Create new submission record with form data
        const subId = `SUB_${crypto.randomUUID()}`;
        await SubmissionRepository.create(subId, {
            transaction_id,
            form_type: "lead_form",
            form_data: {
                loan_amount: formResponse.loan_amount,
                tenure_months: formResponse.tenure_months,
                full_name: formResponse.full_name,
                pan: formResponse.pan,
                email: formResponse.email,
                contact_number: formResponse.contact_number,
                dob: formResponse.dob,
                monthly_income: formResponse.monthly_income,
                employment_type: formResponse.employment_type,
                pincode: formResponse.pincode,
                application_code: applicationCode
            }
        });

        centralLogger.info(`[/select] ✅ Submission created: ${subId}`);

        // All validations passed, send ACK
        ack(res);

        // Async operations after ACK - errors logged but not returned (headers already sent)
        try {
            centralLogger.info(`[/select] Checking eligibility for: ${applicationCode}`);
            const eligibility = await getFatakService().checkEligibility(applicationCode);
            const offer = eligibility.data[0];

            const offerId = `OFFER_${crypto.randomUUID()}`;
            await OfferRepository.create(offerId, {
                application_code: applicationCode,
                offer_amount: offer.offer_amount,
                interest_rate: offer.interest_rate,
                tenure_months: offer.tenure_months,
                processing_fee: offer.processing_fee || 0
            });

            centralLogger.info(`[/select] ✅ Offer created: ${offerId}`);

            const onSelectPayload = {
                context: { ...context, action: "on_select", timestamp: new Date().toISOString() },
                message: {
                    order: {
                        provider: { id: "FATAKPAY_PROV_1" },
                        items: [{
                            id: message.order.items[0].id,
                            xinput: { form_response: { status: "SUCCESS", submission_id: subId } }
                        }],
                        quote: {
                            price: { currency: "INR", value: offer.offer_amount.toString() },
                            breakup: [
                                { title: "Principal", price: { currency: "INR", value: offer.offer_amount.toString() } },
                                { title: "Interest Rate", price: { currency: "INR", value: offer.interest_rate.toString() } }
                            ],
                            ttl: "PT30M"
                        }
                    }
                }
            };
            await sendOndcCallback(context.bap_uri, "on_select", onSelectPayload);
        } catch (asyncErr) {
            centralLogger.error(`[/select] Async error after ACK (non-fatal): ${asyncErr.message}`);
        }
    } catch (err) {
        if (!res.headersSent) {
            centralLogger.error(`[/select] Error:`, err.message);
            const errorInfo = (err.response && fatakpayErrorHandler(err)) || { code: 'SELECT_ERROR', message: err.message };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * Steps 10, 11, 13, 14, 16, 17: /init & /on_init
 * Handles KYC and Bank Mandate redirections.
 */
router.post("/init", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    const { transaction_id } = context;
    
    try {
        const subId = message.order.items[0].xinput.form_response.submission_id;
        
        const submission = await SubmissionRepository.findById(subId);
        if (!submission) {
            centralLogger.error(`[/init] Submission not found: ${subId}`);
            return sendOndcNack(res, 'INVALID_SUBMISSION', 'Submission not found');
        }

        const transaction = await TransactionRepository.findById(submission.transaction_id);
        if (!transaction || !transaction.application_code) {
            centralLogger.error(`[/init] Transaction or application code not found`);
            return sendOndcNack(res, 'INVALID_TRANSACTION', 'Application not found');
        }

        // All validations passed, send ACK
        ack(res);

        let formUrl;
        const currentStage = transaction.current_stage;

        if (currentStage === 'INITIATED' || currentStage === 'SEARCH') {
            centralLogger.info(`[/init] Getting DigiLocker URL for: ${transaction.application_code}`);
            const kyc = await getFatakService().getDigilockerUrl(transaction.application_code);
            formUrl = kyc.data;
            await TransactionRepository.updateStage(transaction.transaction_id, 'INIT');
        } else if (currentStage === 'SELECT') {
            centralLogger.info(`[/init] Initializing E-Mandate for: ${transaction.application_code}`);
            const bankDetails = await BankDetailsRepository.findByCode(transaction.application_code);
            const offer = await OfferRepository.findByCode(transaction.application_code);
            
            if (!bankDetails || !offer) {
                throw new Error("Bank details or offer not found");
            }

            const mandate = await getFatakService().initializeEMandate({
                auth_type: "netbanking",
                email: "user@example.com",
                account_number: bankDetails.account_no,
                ifsc_code: bankDetails.ifsc_code,
                accepted_offer_id: offer.id
            });

            await EmandateRepository.create(transaction.application_code, offer.id, {
                mandate_type: 'E_NACH',
                razorpay_order_id: mandate.data.payload.token.id,
                status: 'INITIATED'
            });

            formUrl = mandate.data.payload.token.bank_account.url;
            await TransactionRepository.updateStage(transaction.transaction_id, 'INIT');
        } else {
            throw new Error("Invalid transaction stage for /init: " + currentStage);
        }

        const onInitPayload = {
            context: { ...context, action: "on_init", timestamp: new Date().toISOString() },
            message: {
                order: {
                    items: [{
                        id: message.order.items[0].id,
                        xinput: { form: { id: "INIT_STEP", url: formUrl } }
                    }]
                }
            }
        };
        await sendOndcCallback(context.bap_uri, "on_init", onInitPayload);
    } catch (err) {
        centralLogger.error(`[/init] Error: ${typeof err.message === 'string' ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = (err.response && fatakpayErrorHandler(err)) || { code: 'INIT_ERROR', message: typeof err.message === 'string' ? err.message : 'Internal error' };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
        // ACK already sent — log and move on (async work failed after ACK)
        centralLogger.error(`[/init] Async error after ACK (non-fatal): ${err.message}`);
    }
}));

/**
 * Steps 19 & 20: /confirm & /on_confirm
 * Sanctions the loan and moves to the disbursement stage.
 */
router.post("/confirm", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    const { transaction_id } = context;
    
    try {
        const subId = message.order.items[0].xinput.form_response.submission_id;
        
        const submission = await SubmissionRepository.findById(subId);
        if (!submission) {
            centralLogger.error(`[/confirm] Submission not found: ${subId}`);
            return sendOndcNack(res, 'INVALID_SUBMISSION', 'Submission not found');
        }

        const transaction = await TransactionRepository.findById(submission.transaction_id);
        if (!transaction || !transaction.application_code) {
            centralLogger.error(`[/confirm] Transaction or application code not found`);
            return sendOndcNack(res, 'INVALID_TRANSACTION', 'Application not found');
        }

        // All validations passed, send ACK
        ack(res);

        centralLogger.info(`[/confirm] Triggering disbursement for: ${transaction.application_code}`);
        await getFatakService().triggerDisbursement(transaction.application_code);
        
        await TransactionRepository.updateStage(transaction.transaction_id, 'CONFIRM');
        await TransactionRepository.updateStatus(transaction.transaction_id, 'SANCTIONED');

        centralLogger.info(`[/confirm] Loan sanctioned: ${transaction.application_code}`);

        const onConfirmPayload = {
            context: { ...context, action: "on_confirm", timestamp: new Date().toISOString() },
            message: {
                order: {
                    id: transaction.application_code,
                    status: "COMPLETED",
                    fulfillment: { state: { descriptor: { code: "DISBURSED" } } }
                }
            }
        };
        await sendOndcCallback(context.bap_uri, "on_confirm", onConfirmPayload);
    } catch (err) {
        centralLogger.error(`[/confirm] Error: ${typeof err.message === 'string' ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = (err.response && fatakpayErrorHandler(err)) || { code: 'CONFIRM_ERROR', message: typeof err.message === 'string' ? err.message : 'Internal error' };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
        centralLogger.error(`[/confirm] Async error after ACK (non-fatal): ${err.message}`);
    }
}));

/**
 * Steps 21, 22, 23: /status & /on_status
 * Provides the final status of the disbursement.
 */
router.post("/status", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    const { transaction_id } = context;
    
    try {
        const appId = message.order.id;
        
        const transaction = await TransactionRepository.findById(transaction_id);
        if (!transaction) {
            centralLogger.error(`[/status] Transaction not found: ${transaction_id}`);
            return sendOndcNack(res, 'INVALID_TRANSACTION', 'Transaction not found');
        }

        // All validations passed, send ACK
        ack(res);

        // Async operations after ACK - errors logged but not returned (headers already sent)
        try {
            centralLogger.info(`[/status] Getting status for: ${transaction.application_code}`);
            const statusResponse = await getFatakService().getApplicationStatus(transaction.application_code);

            if (!statusResponse || !statusResponse.data) {
                centralLogger.warn(`[/status] No status data returned for: ${transaction.application_code}`);
                return;
            }

            await TransactionRepository.updateStatus(transaction.transaction_id, statusResponse.data.stage);

            centralLogger.info(`[/status] Current stage: ${statusResponse.data.stage}`);

            const onStatusPayload = {
                context: { ...context, action: "on_status", timestamp: new Date().toISOString() },
                message: {
                    order: {
                        id: appId,
                        status: statusResponse.data.stage === "Disbursement" ? "COMPLETED" : "IN_PROGRESS",
                        fulfillment: { state: { descriptor: { code: statusResponse.data.stage.toUpperCase() } } }
                    }
                }
            };
            await sendOndcCallback(context.bap_uri, "on_status", onStatusPayload);
        } catch (asyncErr) {
            centralLogger.error(`[/status] Async error after ACK (non-fatal): ${asyncErr.message}`);
        }
    } catch (err) {
        centralLogger.error(`[/status] Error: ${typeof err.message === 'string' ? err.message : JSON.stringify(err.message)}`);
        if (!res.headersSent) {
            const errorInfo = (err.response && fatakpayErrorHandler(err)) || { code: 'STATUS_ERROR', message: typeof err.message === 'string' ? err.message : 'Internal error' };
            return sendOndcNack(res, errorInfo.code, errorInfo.message);
        }
    }
}));

/**
 * Callback Endpoints for External Services
 */

/**
 * Digilocker Callback: Process KYC completion
 */
router.post("/callbacks/digilocker", async (req, res) => {
    try {
        const result = await handleDigilockerCallback(req.body);
        res.status(200).json({ message: "Digilocker callback processed", result });
    } catch (err) {
        console.error("Digilocker Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
});

/**
 * Razorpay E-Mandate Callback: Process mandate authorization
 */
router.post("/callbacks/emandate", async (req, res) => {
    try {
        const result = await handleEmandateCallback(req.body);
        res.status(200).json({ message: "E-Mandate callback processed", result });
    } catch (err) {
        console.error("E-Mandate Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
});

/**
 * E-Sign Callback: Process document signing completion
 */
router.post("/callbacks/esign", async (req, res) => {
    try {
        const result = await handleEsignCallback(req.body);
        res.status(200).json({ message: "E-Sign callback processed", result });
    } catch (err) {
        console.error("E-Sign Callback Error:", err.message);
        res.status(500).json({ message: "Callback processing failed", error: err.message });
    }
});

/**
 * Helper: Utility for ONDC protocol ACK
 */
const ack = (res) => res.status(200).json({ message: { ack: { status: "ACK" } } });

/**
 * Helper: Async Callback with ONDC Auth Headers
 */
async function sendOndcCallback(bppUri, action, payload) {
    const url = `${bppUri}/${action}`;
    const payloadString = JSON.stringify(payload);
    
    try {
        const headers = await createAuthHeaders({
            payload: payloadString,
            subscriberId: BPP_ID,
            uniqueKeyId: process.env.ONDC_UNIQUE_KEY_ID,
            signingPrivateKeyB64: process.env.ONDC_SIGNING_PRIVATE_KEY_BASE64
        });
        
        const response = await axios.post(url, payloadString, { 
            headers: { ...headers, "Content-Type": "application/json" },
            timeout: 30000,
            validateStatus: () => true  // Don't throw on any status code
        });
        
        centralLogger.info(`[Callback] ${action} sent to ${bppUri} - Status: ${response.status}`);
        return response;
    } catch (err) {
        centralLogger.error(`[Callback] Failed to send ${action} to ${bppUri}:`, err.message);
        // Log but don't throw - callback failures shouldn't crash the server
        return null;
    }
}

/**
 * Utility Endpoint: Validate IFSC Code
 * Used by forms to validate bank IFSC codes in real-time
 */
router.get("/validate-ifsc", asyncHandler(async (req, res) => {
    const { ifsc_code } = req.query;

    if (!ifsc_code) {
        return res.status(400).json({
            success: false,
            status_code: 400,
            message: "IFSC code is required",
            data: null
        });
    }

    try {
        const fatakService = getFatakService();
        const result = await fatakService.verifyIFSC(ifsc_code);
        
        if (result?.data) {
            return res.status(200).json({
                success: true,
                status_code: 200,
                message: "IFSC code validated",
                data: result.data
            });
        } else {
            return res.status(400).json({
                success: false,
                status_code: 400,
                message: "Invalid IFSC code",
                data: null
            });
        }
    } catch (error) {
        centralLogger.error(`[validate-ifsc] Error: ${error.message}`);
        return res.status(500).json({
            success: false,
            status_code: 500,
            message: "IFSC validation failed",
            data: null
        });
    }
}));

module.exports = router;
