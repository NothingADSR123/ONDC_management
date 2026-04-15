"use strict";

const axios = require("axios");
const centralLogger = require("../config/logs-config");

/**
 * FatakPay API Helper - Handles all external API calls
 * Routes → Services → Helpers (API calls)
 */

/**
 * Generic POST request helper
 * @param {string} baseUrl - API base URL
 * @param {string} endpoint - API endpoint
 * @param {object} data - Request data
 * @param {object} headers - Request headers
 * @param {boolean} isUrlEncoded - Whether to use URLSearchParams
 * @returns {Promise<object>} API response
 */
async function makePostRequest(baseUrl, endpoint, data, headers, isUrlEncoded = false) {
  try {
    const url = `${baseUrl}${endpoint}`;
    const requestData = isUrlEncoded ? new URLSearchParams(data) : data;

    const response = await axios.post(url, requestData, {
      headers: {
        ...headers,
        'Content-Type': isUrlEncoded
          ? 'application/x-www-form-urlencoded'
          : 'application/json'
      },
      validateStatus: () => true, // Don't throw on any status code
      timeout: 30000
    });

    return response;
  } catch (error) {
    centralLogger.error(`[FatakPay Helper] POST request failed to ${endpoint}:`, error.message);
    throw error;
  }
}

/**
 * Generic GET request helper
 * @param {string} baseUrl - API base URL
 * @param {string} endpoint - API endpoint
 * @param {object} params - Query parameters
 * @param {object} headers - Request headers
 * @returns {Promise<object>} API response
 */
async function makeGetRequest(baseUrl, endpoint, params, headers) {
  try {
    const url = `${baseUrl}${endpoint}`;
    const response = await axios.get(url, {
      params,
      headers,
      validateStatus: () => true,
      timeout: 30000
    });

    return response;
  } catch (error) {
    centralLogger.error(`[FatakPay Helper] GET request failed to ${endpoint}:`, error.message);
    throw error;
  }
}

/**
 * Create token API call
 */
async function createToken(baseUrl, clientId, clientSecret) {
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret
  });

  return axios.post(`${baseUrl}/user/create-token`, params, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30000
  });
}

/**
 * Dedupe check API call
 */
async function dedupeCheckApi(baseUrl, mobile, pan, token) {
  return makeGetRequest(
    baseUrl,
    '/user/api/dedupe-check',
    { mobile, pan },
    { 'Authorization': `Token ${token}` }
  );
}

/**
 * Lead punch API call
 */
async function leadPunchApi(baseUrl, userData, token) {
  return makePostRequest(
    baseUrl,
    '/user/api/lead-punch',
    userData,
    { 'Authorization': `Token ${token}` },
    true // URL encoded
  );
}

/**
 * Eligibility check API call
 */
async function checkEligibilityApi(baseUrl, applicationId, token) {
  const params = new URLSearchParams({ application_id: applicationId });
  return makePostRequest(
    baseUrl,
    '/loan-application/v1/loan-eligibility',
    params,
    { 'Authorization': `Token ${token}` },
    true
  );
}

/**
 * Digilocker URL API call
 */
async function getDigilockerUrlApi(baseUrl, applicationCode, lspId, token) {
  return makeGetRequest(
    baseUrl,
    '/external-api/v1/get-digilocker-url/',
    { application_code: applicationCode, lsp_id: lspId },
    { 'Authorization': `Token ${token}` }
  );
}

/**
 * Proposed loan API call
 */
async function getProposedLoanApi(baseUrl, applicationCode, token) {
  const params = new URLSearchParams({ application: applicationCode });
  return makePostRequest(
    baseUrl,
    '/loan-application/v1/proposed-loan-api',
    params,
    { 'Authorization': `Token ${token}` },
    true
  );
}

/**
 * Submit loan application API call
 */
async function submitLoanApplicationApi(baseUrl, data, token) {
  const params = new URLSearchParams(data);
  return makePostRequest(
    baseUrl,
    '/loan-application/v1/loan-api',
    params,
    { 'Authorization': `Token ${token}` },
    true
  );
}

/**
 * Save additional details API call
 */
async function saveAdditionalDetailsApi(baseUrl, details, token) {
  return makePostRequest(
    baseUrl,
    '/loan-application/v1/save-additional-details',
    details,
    {
      'Authorization': `Token ${token}`,
      'Content-Type': 'application/json'
    },
    false // JSON
  );
}

/**
 * Initialize E-mandate API call
 */
async function initializeEmandateApi(baseUrl, mandateData, token) {
  return makePostRequest(
    baseUrl,
    '/payment-authorizations/v1/emandate',
    mandateData,
    { 'Authorization': `Token ${token}` },
    true
  );
}

/**
 * Verify IFSC API call
 */
async function verifyIFSCApi(baseUrl, ifsc, token) {
  return makePostRequest(
    baseUrl,
    `/external-api/v1/verify-ifsc-code?ifsc_code=${ifsc}`,
    {},
    { 'Authorization': `Token ${token}` },
    false
  );
}

/**
 * Generate E-sign link API call
 */
async function generateEsignLinkApi(baseUrl, applicationCode, callbackUrl, token) {
  return makePostRequest(
    baseUrl,
    '/external-api/v1/generate-esign-api-link',
    {
      application_code: applicationCode,
      insurance_otp_in: "False",
      callback_url: callbackUrl
    },
    { 'Authorization': `Token ${token}` },
    false
  );
}

/**
 * Trigger disbursement API call
 */
async function triggerDisbursementApi(baseUrl, applicationCode, token) {
  const params = new URLSearchParams({
    application_code: applicationCode,
    consent_for_direct_disbursed: "True"
  });
  return makePostRequest(
    baseUrl,
    '/loan-application/v1/offer-disburse',
    params,
    { 'Authorization': `Token ${token}` },
    true
  );
}

/**
 * Get application status API call
 */
async function getApplicationStatusApi(baseUrl, applicationId, token) {
  return makeGetRequest(
    baseUrl,
    '/loan-application/v1/get-application-status',
    { application_id: applicationId },
    { 'Authorization': `Token ${token}` }
  );
}

module.exports = {
  createToken,
  dedupeCheckApi,
  leadPunchApi,
  checkEligibilityApi,
  getDigilockerUrlApi,
  getProposedLoanApi,
  submitLoanApplicationApi,
  saveAdditionalDetailsApi,
  initializeEmandateApi,
  verifyIFSCApi,
  generateEsignLinkApi,
  triggerDisbursementApi,
  getApplicationStatusApi
};
