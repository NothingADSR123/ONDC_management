const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Emandate = sequelize.define('Emandate', {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true
    },
    application_code: {
      type: DataTypes.STRING(50),
      allowNull: false,
      index: true
    },
    order_id: DataTypes.STRING(100),
    customer_id: DataTypes.STRING(100),
    token_id: DataTypes.STRING(100),
    mrn: DataTypes.STRING(100),
    auth_type: DataTypes.ENUM('netbanking', 'debitcard', 'upi'),
    max_amount: DataTypes.DECIMAL(12, 2),
    expiry_date: DataTypes.DATE,
    status: DataTypes.ENUM('PENDING', 'AUTHORIZED', 'FAILED', 'CANCELLED'),
    mandate_data: DataTypes.JSONB,
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE
  }, {
    tableName: 'emandate',
    timestamps: true,
    underscored: false,
    indexes: [{ fields: ['application_code'] }]
  });

  return Emandate;
};
