// Preload script: the only bridge between the sandboxed renderer and the main
// process. With contextIsolation enabled, nothing here leaks into the page
// except the explicitly exposed `window.api` object.
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer } from 'electron';
import {
  IpcChannels,
  IpcEvents,
  type BulkJob,
  type BulkProgress,
  type DombotApi,
} from './shared/ipc';

const api: DombotApi = {
  ping: () => ipcRenderer.invoke(IpcChannels.ping),
  getAppInfo: () => ipcRenderer.invoke(IpcChannels.getAppInfo),
  getReleaseFeed: (force) =>
    ipcRenderer.invoke(IpcChannels.getReleaseFeed, force),
  getUpdaterState: () => ipcRenderer.invoke(IpcChannels.getUpdaterState),
  downloadUpdate: () => ipcRenderer.invoke(IpcChannels.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(IpcChannels.installUpdate),
  showLogFile: () => ipcRenderer.invoke(IpcChannels.showLogFile),
  openExternal: (url) => ipcRenderer.invoke(IpcChannels.openExternal, url),
  saveTextFile: (content, suggestedName) =>
    ipcRenderer.invoke(IpcChannels.saveTextFile, content, suggestedName),
  exportData: () => ipcRenderer.invoke(IpcChannels.exportData),
  importData: (text) => ipcRenderer.invoke(IpcChannels.importData, text),
  hydrateFromCache: () => ipcRenderer.invoke(IpcChannels.hydrateFromCache),
  clearAllCaches: () => ipcRenderer.invoke(IpcChannels.clearAllCaches),
  getPortfolioPricing: () =>
    ipcRenderer.invoke(IpcChannels.getPortfolioPricing),
  getRegistrarRenewalQuote: (target) =>
    ipcRenderer.invoke(IpcChannels.getRegistrarRenewalQuote, target),
  getExchangeRates: () => ipcRenderer.invoke(IpcChannels.getExchangeRates),
  getManualPrices: () => ipcRenderer.invoke(IpcChannels.getManualPrices),
  setManualPrice: (domain, price) =>
    ipcRenderer.invoke(IpcChannels.setManualPrice, domain, price),

  // Registrars
  getDomainDetail: (registrar, domainName, refresh, accountId, cacheOnly) =>
    ipcRenderer.invoke(
      IpcChannels.getDomainDetail,
      registrar,
      domainName,
      refresh,
      accountId,
      cacheOnly,
    ),
  applyDomainOp: (target, op) =>
    ipcRenderer.invoke(IpcChannels.applyDomainOp, target, op),
  getUrlForwarding: (target) =>
    ipcRenderer.invoke(IpcChannels.getUrlForwarding, target),
  getEmailForwarding: (target) =>
    ipcRenderer.invoke(IpcChannels.getEmailForwarding, target),
  getTransferOut: (target) =>
    ipcRenderer.invoke(IpcChannels.getTransferOut, target),
  startBulk: (targets, op) =>
    ipcRenderer.invoke(IpcChannels.startBulk, targets, op),
  cancelBulk: (jobId) => ipcRenderer.invoke(IpcChannels.cancelBulk, jobId),
  getBulkJob: () => ipcRenderer.invoke(IpcChannels.getBulkJob),
  stepBulk: (jobId) => ipcRenderer.invoke(IpcChannels.stepBulk, jobId),
  onBulkProgress: (callback) => {
    const listener = (_e: unknown, p: BulkProgress) => callback(p);
    ipcRenderer.on(IpcEvents.bulkProgress, listener);
    return () => ipcRenderer.removeListener(IpcEvents.bulkProgress, listener);
  },
  onBulkFinished: (callback) => {
    const listener = (_e: unknown, job: BulkJob) => callback(job);
    ipcRenderer.on(IpcEvents.bulkFinished, listener);
    return () => ipcRenderer.removeListener(IpcEvents.bulkFinished, listener);
  },
  listPortfolio: (refresh) =>
    ipcRenderer.invoke(IpcChannels.listPortfolio, refresh),
  syncRegistrar: (name, accountId) =>
    ipcRenderer.invoke(IpcChannels.syncRegistrar, name, accountId),
  getRegistrarCatalog: () =>
    ipcRenderer.invoke(IpcChannels.getRegistrarCatalog),
  connectRegistrarAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.connectRegistrarAccount, ...args),
  createRegistrarAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.createRegistrarAccount, ...args),
  renameRegistrarAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.renameRegistrarAccount, ...args),
  removeRegistrarAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.removeRegistrarAccount, ...args),
  testRegistrarAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.testRegistrarAccount, ...args),
  getRegistrarMetadata: () =>
    ipcRenderer.invoke(IpcChannels.getRegistrarMetadata),
  getRegistrarCredentials: (name, accountId) =>
    ipcRenderer.invoke(IpcChannels.getRegistrarCredentials, name, accountId),
  saveRegistrarCredentials: (...args) =>
    ipcRenderer.invoke(IpcChannels.saveRegistrarCredentials, ...args),
  getProxySettings: () => ipcRenderer.invoke(IpcChannels.getProxySettings),
  saveProxySettings: (proxy) =>
    ipcRenderer.invoke(IpcChannels.saveProxySettings, proxy),
  removeProxySettings: () =>
    ipcRenderer.invoke(IpcChannels.removeProxySettings),
  testProxySettings: (proxy) =>
    ipcRenderer.invoke(IpcChannels.testProxySettings, proxy),
  setRegistrarEnabled: (name, enabled, accountId) =>
    ipcRenderer.invoke(
      IpcChannels.setRegistrarEnabled,
      name,
      enabled,
      accountId,
    ),

  // MCP server
  getMcpInfo: () => ipcRenderer.invoke(IpcChannels.getMcpInfo),
  listPendingApprovals: () =>
    ipcRenderer.invoke(IpcChannels.listPendingApprovals),
  resolveApproval: (id, approve) =>
    ipcRenderer.invoke(IpcChannels.resolveApproval, id, approve),
  listMcpClients: () => ipcRenderer.invoke(IpcChannels.listMcpClients),
  revokeMcpClient: (clientId) =>
    ipcRenderer.invoke(IpcChannels.revokeMcpClient, clientId),
  onApprovalsChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on(IpcEvents.approvalsChanged, listener);
    return () =>
      ipcRenderer.removeListener(IpcEvents.approvalsChanged, listener);
  },
  onPortfolioChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on(IpcEvents.portfolioChanged, listener);
    return () =>
      ipcRenderer.removeListener(IpcEvents.portfolioChanged, listener);
  },
  onSyncRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on(IpcEvents.syncRequested, listener);
    return () => ipcRenderer.removeListener(IpcEvents.syncRequested, listener);
  },
  onNavigateRequested: (callback) => {
    const listener = (_e: unknown, route: string) => callback(route);
    ipcRenderer.on(IpcEvents.navigateRequested, listener);
    return () =>
      ipcRenderer.removeListener(IpcEvents.navigateRequested, listener);
  },

  // Folders
  getFolders: () => ipcRenderer.invoke(IpcChannels.getFolders),
  createFolder: (input) => ipcRenderer.invoke(IpcChannels.createFolder, input),
  updateFolder: (id, patch) =>
    ipcRenderer.invoke(IpcChannels.updateFolder, id, patch),
  reorderFolders: (ids) => ipcRenderer.invoke(IpcChannels.reorderFolders, ids),
  deleteFolder: (id) => ipcRenderer.invoke(IpcChannels.deleteFolder, id),
  assignFolder: (domainName, folderId) =>
    ipcRenderer.invoke(IpcChannels.assignFolder, domainName, folderId),

  // Settings
  getSettings: () => ipcRenderer.invoke(IpcChannels.getSettings),
  updateSettings: (patch) =>
    ipcRenderer.invoke(IpcChannels.updateSettings, patch),
  getPurchases: () => ipcRenderer.invoke(IpcChannels.getPurchases),
  setPurchase: (input) => ipcRenderer.invoke(IpcChannels.setPurchase, input),
  setSale: (input) => ipcRenderer.invoke(IpcChannels.setSale, input),
  setNotes: (domainName, notes) =>
    ipcRenderer.invoke(IpcChannels.setNotes, domainName, notes),
  previewDomainImport: (rows) =>
    ipcRenderer.invoke(IpcChannels.previewDomainImport, rows),
  importDomains: (rows, options) =>
    ipcRenderer.invoke(IpcChannels.importDomains, rows, options),
  getImportedDomains: () => ipcRenderer.invoke(IpcChannels.getImportedDomains),
  updateImportedDomain: (domainName, fields) =>
    ipcRenderer.invoke(IpcChannels.updateImportedDomain, domainName, fields),
  getDomainSpellings: () => ipcRenderer.invoke(IpcChannels.getDomainSpellings),
  setDomainSpellings: (inputs) =>
    ipcRenderer.invoke(IpcChannels.setDomainSpellings, inputs),
  getListPrices: () => ipcRenderer.invoke(IpcChannels.getListPrices),
  setListPrices: (inputs) =>
    ipcRenderer.invoke(IpcChannels.setListPrices, inputs),
  getMarketCatalog: () => ipcRenderer.invoke(IpcChannels.getMarketCatalog),
  listMarketAccounts: () => ipcRenderer.invoke(IpcChannels.listMarketAccounts),
  connectMarketAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.connectMarketAccount, ...args),
  renameMarketAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.renameMarketAccount, ...args),
  linkMarketAccount: (...args) =>
    ipcRenderer.invoke(IpcChannels.linkMarketAccount, ...args),
  setMarketVerification: (...args) =>
    ipcRenderer.invoke(IpcChannels.setMarketVerification, ...args),
  setMarketAccountEnabled: (...args) =>
    ipcRenderer.invoke(IpcChannels.setMarketAccountEnabled, ...args),
  getMarketCredentials: (accountId) =>
    ipcRenderer.invoke(IpcChannels.getMarketCredentials, accountId),
  saveMarketCredentials: (...args) =>
    ipcRenderer.invoke(IpcChannels.saveMarketCredentials, ...args),
  removeMarketAccount: (accountId) =>
    ipcRenderer.invoke(IpcChannels.removeMarketAccount, accountId),
  syncMarketAccount: (accountId) =>
    ipcRenderer.invoke(IpcChannels.syncMarketAccount, accountId),
  getMarketListings: () => ipcRenderer.invoke(IpcChannels.getMarketListings),
  getMarketSales: () => ipcRenderer.invoke(IpcChannels.getMarketSales),
  getListingTrafficHistory: (names) =>
    ipcRenderer.invoke(IpcChannels.getListingTrafficHistory, names),
  getMarketTraffic: () => ipcRenderer.invoke(IpcChannels.getMarketTraffic),
  writeMarketListings: (...args) =>
    ipcRenderer.invoke(IpcChannels.writeMarketListings, ...args),
  pushMarketPrices: (...args) =>
    ipcRenderer.invoke(IpcChannels.pushMarketPrices, ...args),
  startMarketBulk: (...args) =>
    ipcRenderer.invoke(IpcChannels.startMarketBulk, ...args),
  advanceMarketBulk: () => ipcRenderer.invoke(IpcChannels.advanceMarketBulk),
  cancelMarketBulk: (jobId) =>
    ipcRenderer.invoke(IpcChannels.cancelMarketBulk, jobId),
  deleteMarketListings: (...args) =>
    ipcRenderer.invoke(IpcChannels.deleteMarketListings, ...args),
  relistMarketListings: (...args) =>
    ipcRenderer.invoke(IpcChannels.relistMarketListings, ...args),
  refreshMarketListings: (names) =>
    ipcRenderer.invoke(IpcChannels.refreshMarketListings, names),
  requestMarketVerification: (...args) =>
    ipcRenderer.invoke(IpcChannels.requestMarketVerification, ...args),
  setMarketSaleAuthCode: (...args) =>
    ipcRenderer.invoke(IpcChannels.setMarketSaleAuthCode, ...args),
  sendMarketSaleMessage: (...args) =>
    ipcRenderer.invoke(IpcChannels.sendMarketSaleMessage, ...args),
  getMarketListingDefaults: (...args) =>
    ipcRenderer.invoke(IpcChannels.getMarketListingDefaults, ...args),
  setMarketListingDefaults: (...args) =>
    ipcRenderer.invoke(IpcChannels.setMarketListingDefaults, ...args),
  getDomainEvents: () => ipcRenderer.invoke(IpcChannels.getDomainEvents),
  markSold: (items, date) =>
    ipcRenderer.invoke(IpcChannels.markSold, items, date),
  setAlertsDismissed: (ids, dismissed) =>
    ipcRenderer.invoke(IpcChannels.setAlertsDismissed, ids, dismissed),
  setDeparturesDropped: (ids, dropped) =>
    ipcRenderer.invoke(IpcChannels.setDeparturesDropped, ids, dropped),
  setSaleTransferred: (id, transferred) =>
    ipcRenderer.invoke(IpcChannels.setSaleTransferred, id, transferred),
  deleteUserEvent: (id) => ipcRenderer.invoke(IpcChannels.deleteUserEvent, id),
  deleteDomains: (domainNames) =>
    ipcRenderer.invoke(IpcChannels.deleteDomains, domainNames),
  lookupRegistrations: (domainNames) =>
    ipcRenderer.invoke(IpcChannels.lookupRegistrations, domainNames),
  getRegistrationQuote: (registrar, domainName, accountId) =>
    ipcRenderer.invoke(
      IpcChannels.getRegistrationQuote,
      registrar,
      domainName,
      accountId,
    ),

  // Events (polling)
  getRevisions: () => ipcRenderer.invoke(IpcChannels.getRevisions),
};

contextBridge.exposeInMainWorld('api', api);
