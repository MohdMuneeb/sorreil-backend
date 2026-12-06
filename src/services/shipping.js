const { config } = require('../config');
const { requireThat } = require('../middleware/http');
const round = number => Math.round(number * 100) / 100;

function calculate(actual, volumetric, { rate, handling }) {
  const chargeable = Math.max(actual, volumetric);
  const freight = round(chargeable * rate);
  return { actual, volumetric, chargeable, freight, handling, total: round(freight + handling) };
}

function quote(input) {
  const actual = input.weight * (input.weightUnit === 'kg' ? 2.20462262 : 1);
  const factor = input.dimensionUnit === 'cm' ? 1 / 2.54 : 1;
  const volumetric = input.length * input.width * input.height * factor ** 3 / 139;
  return ['Air', 'Sea'].map(method => ({
    method: method.toLowerCase(), ...calculate(actual, volumetric, config.rates[method]),
  }));
}

function estimate(parcel) {
  const { weight, length, width, height, rate, handling } = parcel.receipt;
  const result = calculate(weight, length * width * height / 139, { rate, handling });
  return { volume: result.volumetric, chargeable: result.chargeable, rate,
    freight: result.freight, handling, other: 0, total: result.total };
}

function attachment(invoice) {
  if (!invoice.dataBase64) return null;
  const bytes = Buffer.from(invoice.dataBase64, 'base64');
  const signatures = {
    'application/pdf': Buffer.from('%PDF-'),
    'image/png': Buffer.from('89504e470d0a1a0a', 'hex'),
    'image/jpeg': Buffer.from('ffd8ff', 'hex'),
  };
  const signature = signatures[invoice.contentType];
  requireThat(bytes.subarray(0, signature.length).equals(signature), 400, 'Invalid invoice file signature.');
  return bytes;
}

module.exports = { quote, estimate, attachment };
