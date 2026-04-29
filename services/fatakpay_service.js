const axios = require('axios');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const centralLogger = require('../config/logs-config');
console.log('[DEBUG] centralLogger loaded');

class FatakPayService {
    constructor() {
        this.baseUrl = process.env.FATAK_API_BASE_URL || "https://uatonboardingapi.fatakpay.com";
        // Using valid UAT credentials from environment
        this.clientId = process.env.FATAK_CLIENT_ID;
        this.clientSecret = process.env.FATAK_CLIENT_SECRET;
        this.token = null;
        
        // Validate that credentials are available
        if (!this.clientId || !this.clientSecret) {
            console.warn("⚠️  FatakPay credentials not found in environment variables");
        }
    }

    /** 1. Token Generation [cite: 69, 72] */
    async generateToken() {
        try {
            if (!this.clientId || !this.clientSecret) {
                throw new Error("FatakPay credentials (client_id, client_secret) are not configured in environment variables");
            }
            
            centralLogger.info("[FatakPay] 🔑 Generating token with credentials...");
            const params = new URLSearchParams({
                client_id: this.clientId,
                client_secret: this.clientSecret
            });
            const response = await axios.post(`${this.baseUrl}/user/create-token`, params, {
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                timeout: 30000
            });
            
            console.log('[generateToken] FatakPay Response:', JSON.stringify(response.data, null, 2));
            
            centralLogger.info("[FatakPay] Token API Response:", JSON.stringify({
                status: response.status,
                success: response.data.success,
                data_exists: !!response.data.data,
                message: response.data.message
            }));
            
            // Validate response structure
            if (!response.data.success) {
                throw new Error(`Token generation failed: ${response.data.message}`);
            }
            
            if (!response.data.data || !response.data.data.access_token) {
                centralLogger.error("[FatakPay] Invalid token response structure:", JSON.stringify(response.data));
                throw new Error(`Token generation failed: No access_token in response. Data: ${JSON.stringify(response.data.data)}`);
            }
            
            this.token = response.data.data.access_token; // [cite: 86]
            centralLogger.info("[FatakPay] ✅ Token Generated Successfully");
            return this.token;
        } catch (error) {
            centralLogger.error("[FatakPay] ❌ Token Generation Failed:", {
                message: error.message,
                response_status: error.response?.status,
                response_data: error.response?.data
            });
            throw error;
        }
    }

    getHeaders(isMultipart = false) {
        if (!this.token) {
            throw new Error("Token not available. Call generateToken() first.");
        }
        
        return {
            'Authorization': `Token ${this.token}`, // [cite: 101]
            'Content-Type': isMultipart ? 'application/x-www-form-urlencoded' : 'application/json'
        };
    }

    /** 2. Dedupe Check [cite: 112, 115] */
    async dedupeCheck(mobile, pan) {
        try {
            if (!this.token) await this.generateToken();
            centralLogger.info(`[FatakPay] 🔍 Dedupe Check - mobile: ${mobile}, pan: ${pan}`);
            const response = await axios.get(`${this.baseUrl}/user/api/dedupe-check`, {
                params: { mobile, pan },
                headers: { 'Authorization': `Token ${this.token}` },
                validateStatus: () => true,
                timeout: 30000
            });
            
            centralLogger.info("[FatakPay] Dedupe response:", JSON.stringify(response.data));
            
            if (!response.data.success) {
                const error = new Error(response.data.message || 'Dedupe check failed');
                error.response = response;
                throw error;
            }
            
            centralLogger.info("[FatakPay] ✅ Dedupe check passed");
            return response.data;
        } catch (error) {
            centralLogger.error("[FatakPay] ❌ Dedupe Check Error:", error.message);
            throw error;
        }
    }

    /** 3. Lead Punch [cite: 165, 169] */
    async leadPunch(userData) {
        try {
            if (!this.token) await this.generateToken();
            centralLogger.info("[FatakPay] 📤 Lead Punch - data keys:", Object.keys(userData).join(", "));
            
            const params = new URLSearchParams(userData); // [cite: 170]
            const response = await axios.post(`${this.baseUrl}/user/api/lead-punch`, params, {
                headers: this.getHeaders(true),
                validateStatus: () => true,  // Don't throw on any status code
                timeout: 30000
            });
            
            centralLogger.info(`[FatakPay] Lead Punch Response Status: ${response.status}`);
            centralLogger.info("[FatakPay] Lead Punch Response:", JSON.stringify(response.data, null, 2));
            
            // Check if response indicates success
            if (!response.data.success) {
                const error = new Error(response.data.message || 'Lead punch failed');
                error.response = response;
                throw error;
            }
            
            centralLogger.info("[FatakPay] ✅ Lead punch successful");
            return response.data;
        } catch (error) {
            centralLogger.error("[FatakPay] ❌ Lead Punch Error:", {
                message: error.message,
                status: error.response?.status,
                data: error.response?.data
            });
            throw error;
        }
    }

    /** 4. Eligibility Check [cite: 255, 258] */
    async checkEligibility(applicationId) {
        if (!this.token) await this.generateToken();
        const params = new URLSearchParams({ application_id: applicationId });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/loan-eligibility`, params, {
            headers: this.getHeaders(true),
            timeout: 30000
        });
        return response.data;
    }

    /** 5. KYC Digilocker URL [cite: 302, 305] */
    async getDigilockerUrl(applicationCode, lspId = 64) {
        // Check if we're in mock mode for Pramaan testing
        if (process.env.MOCK_KYC === 'true') {
            centralLogger.info(`[MOCK] Skipping real Digilocker, returning mock success`);
            return {
                success: true,
                message: 'Redirect url (MOCKED)',
                data: `${process.env.BPP_URI}/forms/kyc?application_code=${applicationCode}&lsp_id=${lspId}`,
                status: true,
                status_code: 200
            };
        }
        
        // Real implementation for production
        if (!this.token) await this.generateToken();
        const response = await axios.get(`${this.baseUrl}/external-api/v1/get-digilocker-url/`, {
            params: { application_code: applicationCode, lsp_id: lspId },
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /** 6. Digilocker Callback API - Verify KYC completion */
    async verifyDigilockerCallback(code, state) {
        // Check if we're in mock mode for Pramaan testing
        if (process.env.MOCK_KYC === 'true') {
            centralLogger.info(`[MOCK] Skipping FatakPay callback verification`);
            return {
                success: true,
                message: 'Aadhar verification successful (MOCKED)',
                data: {
                    aadhar: true,
                    pan: true,
                    status: true,
                    reason: 'Aadhar verification successful (MOCKED)'
                },
                status_code: 200
            };
        }
        
        // Real implementation for production
        if (!this.token) await this.generateToken();
        const response = await axios.get(`${this.baseUrl}/external-api/v1/digi-locker-callback/`, {
            params: { code, state },
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /** 8. Proposed Loan API [cite: 397, 400] */
    async getProposedLoan(applicationCode) {
        if (!this.token) await this.generateToken();
        const params = new URLSearchParams({ application: applicationCode });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/proposed-loan-api`, params, {
            headers: this.getHeaders(true),
            timeout: 30000
        });
        return response.data;
    }

    /** 9. Loan Application API (Consents) [cite: 500, 503] */
    async submitLoanApplication(data) {
        if (!this.token) await this.generateToken();
        const params = new URLSearchParams(data);
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/loan-api`, params, {
            headers: this.getHeaders(true),
            timeout: 30000
        });
        return response.data;
    }

    /** 12. Save Additional Details [cite: 882, 885] */
    async saveAdditionalDetails(details) {
        if (!this.token) await this.generateToken();
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/save-additional-details`, details, {
            headers: { 'Authorization': `Token ${this.token}`, 'Content-Type': 'application/json' },
            timeout: 30000
        });
        return response.data;
    }

    /** 13. E-Nach API [cite: 941, 944] */
    async initializeEMandate(mandateData) {
        if (!this.token) await this.generateToken();
        const params = new URLSearchParams(mandateData);
        const response = await axios.post(`${this.baseUrl}/payment-authorizations/v1/emandate`, params, {
            headers: this.getHeaders(true),
            timeout: 30000
        });
        return response.data;
    }

    /** 15. IFSC Code API [cite: 1045, 1049] */
    async verifyIFSC(ifsc) {
        if (!this.token) await this.generateToken();
        const response = await axios.post(`${this.baseUrl}/external-api/v1/verify-ifsc-code?ifsc_code=${ifsc}`, {}, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /** 18. Aadhar E-sign Link [cite: 1254, 1257] */
    async generateEsignLink(applicationCode, callbackUrl) {
        if (!this.token) await this.generateToken();
        const response = await axios.post(`${this.baseUrl}/external-api/v1/generate-esign-api-link`, {
            application_code: applicationCode,
            insurance_otp_in: "False",
            callback_url: callbackUrl
        }, { headers: this.getHeaders(), timeout: 30000 });
        return response.data;
    }

    /** 22. User Disburse API [cite: 1329, 1332] */
    async triggerDisbursement(applicationCode) {
        if (!this.token) await this.generateToken();
        const params = new URLSearchParams({ 
            application_code: applicationCode, 
            consent_for_direct_disbursed: "True" 
        });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/offer-disburse`, params, {
            headers: this.getHeaders(true),
            timeout: 30000
        });
        return response.data;
    }

    /** 23. Application Status API [cite: 1357, 1361] */
    async getApplicationStatus(applicationId) {
        if (!this.token) await this.generateToken();
        const response = await axios.get(`${this.baseUrl}/loan-application/v1/get-application-status`, {
            params: { application_id: applicationId },
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }
}

const instance = new FatakPayService();
console.log("[FATAKPAY_SERVICE] Creating instance with methods:", Object.getOwnPropertyNames(Object.getPrototypeOf(instance)));
console.log("[FATAKPAY_SERVICE] Instance type:", typeof instance);
console.log("[FATAKPAY_SERVICE] Has generateToken:", typeof instance.generateToken);

// Export both as default and as named export for flexibility
module.exports = instance;
module.exports.getFatakService = () => instance;