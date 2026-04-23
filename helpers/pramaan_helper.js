"use strict";

const axios = require("axios");
const { createAuthHeaders } = require("./ondc_auth");
const centralLogger = require("../config/logs-config");

/**
 * ONDC Protocol Helper Functions
 * Handles all external API calls and ONDC-specific utilities
 */

/**
 * Send ONDC ACK response
 * @param {object} res - Express response object
 * @returns {void}
 */
const ack = (res) => {
  res.status(200).json({ message: { ack: { status: "ACK" } } });
};

/**
 * Send ONDC Callback with Authentication
 * Sends callback to BAP with proper ONDC auth headers
 * @param {string} bapUri - Recipient BAP URI for callback
 * @param {string} action - ONDC action (on_search, on_select, etc)
 * @param {object} context - ONDC context object
 * @param {object} message - Callback message payload
 * @returns {Promise<object|null>} Response from callback endpoint or null on error
 */
async function sendOndcCallback(bapUri, action, context, message) {
  const fullPayload = {
    context: { ...context, action, timestamp: new Date().toISOString() },
    message
  };

  const url = `${bapUri}/${action}`;
  const payloadString = JSON.stringify(fullPayload);

  try {
    // Log the exact payload being signed (critical for debugging)
    console.log(`[Callback] 📤 Sending ${action} to: ${url}`);
    console.log(`[Callback] Payload length: ${payloadString.length}`);
    centralLogger.info(`[Callback] FULL PAYLOAD for ${action}:`, payloadString);
    centralLogger.info(`[Callback] Payload summary:`, {
      action,
      payloadLength: payloadString.length,
      contextFields: Object.keys(fullPayload.context),
      contextOrder: Object.keys(fullPayload.context).join(" → "),
      messageHasMessage: !!message,
      messageKeys: Object.keys(message || {})
    });
    
    centralLogger.info(`[Callback] Context details:`, {
      domain: fullPayload.context.domain,
      version: fullPayload.context.version,
      action: fullPayload.context.action,
      transaction_id: fullPayload.context.transaction_id,
      message_id: fullPayload.context.message_id,
      timestamp: fullPayload.context.timestamp,
      bap_id: fullPayload.context.bap_id,
      bap_uri: fullPayload.context.bap_uri,
      bpp_id: fullPayload.context.bpp_id,
      bpp_uri: fullPayload.context.bpp_uri
    });
    
    centralLogger.info(`[Callback] Sending ${action} to: ${url}`);
    
    // Get ONDC auth headers
    const headers = await createAuthHeaders({
      payload: payloadString,
      subscriberId: process.env.BPP_ID,
      uniqueKeyId: process.env.ONDC_UNIQUE_KEY_ID,
      signingPrivateKeyB64: process.env.ONDC_SIGNING_PRIVATE_KEY_BASE64
    });

    // Log the auth headers
    console.log(`[Callback] ✅ Auth headers generated for ${action}`);
    centralLogger.info(`[Callback] Authorization headers for ${action}:`, {
      authorization: headers.authorization ? headers.authorization.substring(0, 100) + '...' : 'MISSING',
      digest: headers.digest ? headers.digest.substring(0, 100) + '...' : 'MISSING',
      headerCount: Object.keys(headers).length
    });

    // Send callback with auth headers
    const response = await axios.post(url, payloadString, {
      headers: { ...headers, "Content-Type": "application/json" },
      timeout: 30000,
      validateStatus: () => true // Don't throw on any status code
    });

    console.log(`[Callback] ${action} response: Status=${response.status}`);
    centralLogger.info(
      `[Callback] ${action} sent to ${bapUri} - Status: ${response.status}`
    );
    
    // Log COMPLETE response from Pramaan/BAP (this will help debug if they're silently rejecting)
    if (response.data) {
      console.log(`[Callback] Response body:`, JSON.stringify(response.data));
      centralLogger.info(`[Callback] FULL Response body from ${bapUri}:`, 
        typeof response.data === 'string' ? response.data : JSON.stringify(response.data, null, 2)
      );
    } else {
      console.warn(`[Callback] ⚠️ EMPTY response body from ${bapUri} - Status: ${response.status}`);
      centralLogger.warn(`[Callback] EMPTY response body from ${bapUri} - Status: ${response.status}`);
    }
    
    // Also log response headers
    if (response.headers) {
      centralLogger.info(`[Callback] Response headers from ${bapUri}:`, response.headers);
    }
    
    if (response.status !== 200) {
      console.warn(`[Callback] ⚠️ Non-200 status ${response.status} for ${action}`);
      centralLogger.warn(
        `[Callback] Unexpected status ${response.status} for ${action}. Full response:`,
        {
          status: response.status,
          statusText: response.statusText,
          data: response.data,
          headers: response.headers
        }
      );
    }
    
    return response;
  } catch (err) {
    // CRITICAL: Log to both console AND centralLogger so errors are ALWAYS visible
    console.error(`[Callback] ❌ FAILED to send ${action} to ${url}:`, err.message);
    if (err.code) console.error(`[Callback] Error code: ${err.code}`);
    if (err.response) console.error(`[Callback] Response status: ${err.response.status}, data:`, err.response.data);
    
    centralLogger.error(
      `[Callback] Failed to send ${action} to ${url}:`,
      { 
        message: err.message,
        code: err.code,
        response: err.response?.status
      }
    );
    // Log but don't throw - callback failures shouldn't crash the server
    return null;
  }
}

/**
 * Send ONDC NACK (error) response
 * @param {object} res - Express response object
 * @param {string} code - Error code
 * @param {string} message - Error message
 * @returns {void}
 */
const nack = (res, code, message) => {
  res.status(200).json({
    message: {
      ack: { status: "NACK" },
      error: { type: code, message }
    }
  });
};

module.exports = {
  ack,
  nack,
  sendOndcCallback
};
