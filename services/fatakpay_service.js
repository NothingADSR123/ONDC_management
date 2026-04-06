const axios = require('axios');

class FatakPayService {
    constructor() {
        this.baseUrl = "https://uatonboardingapi.fatakpay.com";
        // Using provided UAT credentials [cite: 67, 74]
        this.clientId = process.env.FATAK_CLIENT_ID || "uk1z20fXkGQVBfIUbOVzrEWjIQHz2RrZEYOBbXNE";
        this.clientSecret = process.env.FATAK_CLIENT_SECRET || "jG5JwuSJTfBZCUhZKLtthpiGlbmlu3uMihgSK0Qx1f5FCtANGJR8g0OdRvjGorNQhVDHTMe1pnOhKI1Pm483sxrVLYZpATqrOMX30NHj1UsYxjaoqfXotUTioBhE0262";
        this.token = null;
    }

    /** 1. Token Generation [cite: 69, 72] */
    async generateToken() {
        try {
            const response = await axios.post(`${this.baseUrl}/user/create-token`, {
                client_id: this.clientId,
                client_secret: this.clientSecret
            });
            this.token = response.data.data.access_token; // [cite: 86]
            return this.token;
        } catch (error) {
            console.error("Token Generation Failed:", error.response?.data || error.message);
            throw error;
        }
    }

    getHeaders(isMultipart = false) {
        return {
            'Authorization': `Token ${this.token}`, // [cite: 101]
            'Content-Type': isMultipart ? 'application/x-www-form-urlencoded' : 'application/json'
        };
    }

    /** 2. Dedupe Check [cite: 112, 115] */
    async dedupeCheck(mobile, pan) {
        const response = await axios.get(`${this.baseUrl}/user/api/dedupe-check`, {
            params: { mobile, pan },
            headers: this.getHeaders()
        });
        return response.data;
    }

    /** 3. Lead Punch [cite: 165, 169] */
    async leadPunch(userData) {
        const params = new URLSearchParams(userData); // [cite: 170]
        const response = await axios.post(`${this.baseUrl}/user/api/lead-punch`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 4. Eligibility Check [cite: 255, 258] */
    async checkEligibility(applicationId) {
        const params = new URLSearchParams({ application_id: applicationId });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/loan-eligibility`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 5. KYC Digilocker URL [cite: 302, 305] */
    async getDigilockerUrl(applicationCode, lspId = 64) {
        const response = await axios.get(`${this.baseUrl}/external-api/v1/get-digilocker-url/`, {
            params: { application_code: applicationCode, lsp_id: lspId },
            headers: this.getHeaders()
        });
        return response.data;
    }

    /** 8. Proposed Loan API [cite: 397, 400] */
    async getProposedLoan(applicationCode) {
        const params = new URLSearchParams({ application: applicationCode });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/proposed-loan-api`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 9. Loan Application API (Consents) [cite: 500, 503] */
    async submitLoanApplication(data) {
        const params = new URLSearchParams(data);
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/loan-api`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 12. Save Additional Details [cite: 882, 885] */
    async saveAdditionalDetails(details) {
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/save-additional-details`, details, {
            headers: { 'Authorization': `Token ${this.token}`, 'Content-Type': 'application/json' }
        });
        return response.data;
    }

    /** 13. E-Nach API [cite: 941, 944] */
    async initializeEMandate(mandateData) {
        const params = new URLSearchParams(mandateData);
        const response = await axios.post(`${this.baseUrl}/payment-authorizations/v1/emandate`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 15. IFSC Code API [cite: 1045, 1049] */
    async verifyIFSC(ifsc) {
        const response = await axios.post(`${this.baseUrl}/external-api/v1/verify-ifsc-code?ifsc_code=${ifsc}`, {}, {
            headers: this.getHeaders()
        });
        return response.data;
    }

    /** 18. Aadhar E-sign Link [cite: 1254, 1257] */
    async generateEsignLink(applicationCode, callbackUrl) {
        const response = await axios.post(`${this.baseUrl}/external-api/v1/generate-esign-api-link`, {
            application_code: applicationCode,
            insurance_otp_in: "False",
            callback_url: callbackUrl
        }, { headers: this.getHeaders() });
        return response.data;
    }

    /** 22. User Disburse API [cite: 1329, 1332] */
    async triggerDisbursement(applicationCode) {
        const params = new URLSearchParams({ 
            application_code: applicationCode, 
            consent_for_direct_disbursed: "True" 
        });
        const response = await axios.post(`${this.baseUrl}/loan-application/v1/offer-disburse`, params, {
            headers: this.getHeaders(true)
        });
        return response.data;
    }

    /** 23. Application Status API [cite: 1357, 1361] */
    async getApplicationStatus(applicationId) {
        const response = await axios.get(`${this.baseUrl}/loan-application/v1/get-application-status`, {
            params: { application_id: applicationId },
            headers: this.getHeaders()
        });
        return response.data;
    }
}

module.exports = new FatakPayService();