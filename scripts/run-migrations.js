#!/usr/bin/env node

/**
 * Database Migration Script
 * Runs the SQL schema file to create all required tables
 */

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    database: process.env.DB_NAME || 'fatakpay_ondc',
    user: process.env.DB_USER || 'ondc_user',
    password: process.env.DB_PASSWORD || 'your_secure_password_here',
});

async function runMigrations() {
    let client;
    try {
        client = await pool.connect();
        console.log('✅ Connected to PostgreSQL');

        // Read the schema file
        const schemaPath = path.join(__dirname, '../database/schema.sql');
        const schema = fs.readFileSync(schemaPath, 'utf-8');

        console.log('📋 Running schema migration...');
        
        // Execute the schema
        await client.query(schema);

        console.log('✅ Database migration completed successfully');

        // Get table count
        const res = await client.query(`
            SELECT COUNT(*) FROM information_schema.tables 
            WHERE table_schema = 'public'
        `);
        
        console.log(`✅ Created ${res.rows[0].count} table(s)`);

        // List tables
        const tables = await client.query(`
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'public'
            ORDER BY table_name
        `);

        console.log('\n📊 Tables created:');
        tables.rows.forEach(row => {
            console.log(`   ✓ ${row.table_name}`);
        });

        console.log(`\n✅ Total: ${tables.rows.length} tables`);

    } catch (error) {
        console.error('❌ Migration failed:', error.message);
        if (error.detail) console.error('   Details:', error.detail);
        if (error.hint) console.error('   Hint:', error.hint);
        process.exit(1);
    } finally {
        if (client) client.release();
        await pool.end();
    }
}

// Run migrations
runMigrations();
