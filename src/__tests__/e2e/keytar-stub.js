const Module = require('module');

const secrets = new Map();
const key = (service, account) => `${service}/${account}`;
const stub = {
  getPassword: async (service, account) => secrets.get(key(service, account)) ?? null,
  setPassword: async (service, account, value) => void secrets.set(key(service, account), value),
  deletePassword: async (service, account) => secrets.delete(key(service, account)),
};

const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'keytar' ? stub : load.call(this, request, ...rest);
};
