"use strict";

const express = require("express");
const path = require("path");
require("dotenv").config();

// Service and middleware imports
const ondcServices = require("../services/ondcServices");
const { 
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
    
    try {
      // Send ACK immediately
      ack(res);

      // Delegate business logic to service layer
      const searchResult = await ondcServices.handleSearchRequest(context);

      // Send on_search callback asynchronously after ACK
      await sendOndcCallback(
        context.bap_uri,
        "on_search",
        { ...searchResult.context, bpp_id: BPP_ID, bpp_uri: BPP_URI },
        searchResult.message
      );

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
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/forms/submit", asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    const { transaction_id } = context;
    const { formId } = message;
    
    try {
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
            formId: formId,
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
        const onSelectPayload = {
            order: {
                provider: { id: "FATAKPAY_PROV_1" },
                items: [{
                    id: message.order.items[0].id,
                    xinput: { form_response: { status: "SUCCESS", submission_id: selectResult.submission_id } }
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

        await sendOndcCallback(context.bap_uri, "on_select", context, onSelectPayload);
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
 * Steps 10, 11, 13, 14, 16, 17: /init & /on_init
 * Route handles request validation and response
 * Business logic delegated to ondcServices
 */
router.post("/init", validateOndcRequest, asyncHandler(async (req, res) => {
    const { context, message } = req.body;
    
    try {
        const submissionId = message.order.items[0].xinput.form_response.submission_id;
        
        // Send ACK immediately
        ack(res);

        // Delegate business logic to service layer
        const initResult = await ondcServices.handleInitRequest(context, submissionId);

        // Send on_init callback asynchronously after ACK
        const onInitPayload = {
            order: {
                items: [{
                    id: message.order.items[0].id,
                    xinput: { form: { id: "INIT_STEP", url: initResult.form_url } }
                }]
            }
        };

        await sendOndcCallback(context.bap_uri, "on_init", context, onInitPayload);
        centralLogger.info(`[/init] ✅ Init completed for transaction: ${context.transaction_id}`);
    } catch (err) {
        centralLogger.error(`[/init] Error: ${typeof err.message === "string" ? err.message : JSON.stringify(err.message)}`);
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
        ack(res);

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

        await sendOndcCallback(context.bap_uri, "on_confirm", context, onConfirmPayload);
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
        ack(res);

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

module.exports = router;
