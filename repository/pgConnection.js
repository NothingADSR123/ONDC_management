/**
 * PostgreSQL Database Connection Module
 * Manages connection pool and database initialization
 */

const { Pool } = require('pg');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

let pool = null;

/**
 * Initialize database connection pool
 */
const connectDB = async () => {
  try {
    const dbConfig = {
      host: process.env.DB_HOST || 'localhost',
      port: process.env.DB_PORT || 5432,
      user: process.env.DB_USER || 'ondc_user',
      password: process.env.DB_PASSWORD || 'your_secure_password_here',
      database: process.env.DB_NAME || 'fatakpay_ondc',
      max: 20,
      idleTimeoutMillis: 120000,  // 2 minutes (increased from 30s)
      connectionTimeoutMillis: 5000,  // 5 seconds (increased from 2s)
      statement_timeout: 30000,  // 30 seconds per query
      application_name: 'fatakpay_ondc'
    };

    pool = new Pool(dbConfig);

    // Test the connection
    const client = await pool.connect();
    console.log('✅ PostgreSQL connection established successfully');
    client.release();

    return pool;
  } catch (error) {
    console.error('❌ Failed to connect to PostgreSQL:', error.message);
    throw error;
  }
};

/**
 * Get database pool instance
 */
const getPool = () => {
  if (!pool) {
    throw new Error('Database pool not initialized. Call connectDB() first.');
  }
  return pool;
};

/**
 * Execute a query
 */
const query = async (text, params) => {
  const client = await getPool().connect();
  try {
    const result = await client.query(text, params);
    return result;
  } finally {
    client.release();
  }
};

/**
 * Execute transaction
 */
const transaction = async (callback) => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Transaction failed:', error.message);
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Close the database connection pool
 */
const closeDB = async () => {
  if (pool) {
    await pool.end();
    console.log('✅ PostgreSQL connection pool closed');
  }
};

/**
 * Health check - verify database connectivity
 */
const healthCheck = async () => {
  try {
    const result = await query('SELECT NOW()');
    return { status: 'healthy', timestamp: result.rows[0].now };
  } catch (error) {
    console.error('Database health check failed:', error);
    return { status: 'unhealthy', error: error.message };
  }
};

module.exports = {
  connectDB,
  getPool,
  query,
  transaction,
  closeDB,
  healthCheck
};
