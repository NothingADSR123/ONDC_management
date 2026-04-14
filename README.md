# FatakPay ONDC Integration - BPP Management System

A Node.js backend for FatakPay ONDC integration managing loan application lifecycle.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Running the App](#running-the-app)
- [API Endpoints](#api-endpoints)
- [Database](#database)
- [Testing](#testing)
- [Commands](#commands)

## Prerequisites

- Node.js (v14+)
- npm (v6+)
- PostgreSQL (v12+)

## Installation

```bash
npm install
```

## Configuration

Create a `.env` file in the root directory with:

```env
# Server
SERVER_PORT=3000
NODE_ENV=development

# Database
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_password
DB_NAME=fatakpay_ondc

# FatakPay API
FATAK_API_BASE_URL=https://uatonboardingapi.fatakpay.com
FATAK_CLIENT_ID=your_client_id
FATAK_CLIENT_SECRET=your_client_secret
FATAK_LSP_ID=64

# ONDC
BPP_ID=your_bpp_id
BPP_URI=http://localhost:3000
```

Optional Firebase and Google Cloud configs can be added as needed.  


## Running the App

```bash
# Start server
npm start

```

Server runs on `http://localhost:3000`

## Database

```bash
# Create database
createdb -U postgres fatakpay_ondc

# Run migrations
npm run migrate:sequelize

```

**Models:**
- transactions
- applications
- submissions
- offers
- bank_details
- emandate

## API Endpoints

### Main Endpoints

- `POST /search` - Initiate transaction and provide catalog
- `POST /select` - Select loan offer
- `POST /init` - Initialize order
- `POST /confirm` - Confirm order
- `GET /status` - Check application status

### Form Endpoints

- `POST /forms/submit` - Submit loan application
- `POST /forms/bank-details` - Submit bank information
- `POST /forms/emandate` - Submit e-mandate details



## Commands

```bash
# Setup
npm install
npm run migrate:sequelize

# Development
npm start

# Testing
npm run test
node scripts/run-real-api-tests.js
node test-db-connection.js

# Database
createdb -U postgres fatakpay_ondc
psql -U postgres -d fatakpay_ondc

# Logs
tail -f logs/*.log               # Linux/Mac
Get-Content logs\*.log -Tail 50  # Windows
```

---

**Version**: 1.0.0 | **Status**: Production Ready
