const coreFiles = [
  'wl-dates.js', 'wl-evidence.js', 'wl-core.js', 'wl-mail.js', 'wl-msg.js', 'wl-document.js',
  'wl-ingest.js', 'wl-files.js', 'vendor/pdfjs.js', 'vendor/pdfjs-worker.js', 'vendor/PDFJS-LICENSE.txt'
];
export const appAssets = new Map([
  ['index2.html', 'text/html'], ['automation-client.js', 'text/javascript'], ['white-lightning-ui.js', 'text/javascript'], ['report-contract.js', 'text/javascript'],
  ['honkytonk.png', 'image/png'], ['honkytonk_mini.png', 'image/png'], ['honkytonk.ico', 'image/x-icon'],
  ...coreFiles.map(file => ['white-lightning/' + file, file.endsWith('.js') ? 'text/javascript' : 'text/plain'])
]);
