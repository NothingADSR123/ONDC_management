require('dotenv').config();
const { Sequelize } = require('sequelize');
const seq = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASSWORD, {
  host: process.env.DB_HOST, port: process.env.DB_PORT, dialect: 'postgres', logging: false
});

async function main() {
  try {
    const [rows] = await seq.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'offers' ORDER BY ordinal_position");
    console.log('OFFERS COLUMNS:');
    rows.forEach(r => console.log(`  ${r.column_name} (${r.data_type})`));
    if (rows.length === 0) {
      console.log('  TABLE DOES NOT EXIST - needs to be created');
    }
  } catch(e) {
    console.log('ERR:', e.message);
  }
  await seq.close();
}
main();
