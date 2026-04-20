const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Offer = sequelize.define('Offer', {
    offer_id: {
      type: DataTypes.STRING(100),
      primaryKey: true,
      allowNull: false
    },
    application_code: {
      type: DataTypes.STRING(100),
      allowNull: false,
      index: true
    },
    offer_amount: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false
    },
    interest_rate: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: false
    },
    tenure_months: {
      type: DataTypes.INTEGER,
      allowNull: false
    },
    processing_fee: {
      type: DataTypes.DECIMAL(12, 2),
      defaultValue: 0
    },
    emi_amount: DataTypes.DECIMAL(12, 2),
    total_payable: DataTypes.DECIMAL(12, 2),
    accepted: {
      type: DataTypes.BOOLEAN,
      defaultValue: false
    },
    accepted_at: DataTypes.DATE
  }, {
    tableName: 'offers',
    timestamps: false,
    underscored: false,
    indexes: [
      { fields: ['application_code'] },
      { fields: ['accepted'] }
    ]
  });

  Offer.associate = (models) => {
    Offer.belongsTo(models.Application, {
      foreignKey: 'application_code',
      targetKey: 'application_code',
      as: 'application'
    });
  };

  return Offer;
};
