// Fails CI on any production advisory of moderate severity or higher, except
// the advisories listed below. Each exception must say why it cannot be
// reached and when to remove it.
const { execSync } = require('node:child_process');

const EXEMPT = {
  // glob <=14.0.5: an absolute `ignore` pattern is bypassed when the root path
  // contains braces. It reaches us only through archiver-utils (archiver and
  // exceljs), whose `glob ^10` / `^7` ranges have no fixed release, and
  // Fiscora never calls archive.glob() or archive.directory().
  // Remove once archiver ships a CommonJS release that allows glob >=14.0.6.
  'GHSA-c6wh-w8c3-cv3g': 'glob ignore bypass, unreachable through archiver',
};

const LEVELS = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

let raw;
try {
  raw = execSync('npm audit --omit=dev --json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
} catch (error) {
  // npm audit exits with 1 when it finds vulnerabilities; its JSON is on stdout.
  raw = error.stdout;
}
const report = JSON.parse(raw);
if (report.error) {
  console.error('npm audit failed:', report.error.summary ?? report.error);
  process.exit(1);
}

const blocking = new Map();
const exempted = new Set();
for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
  for (const via of vulnerability.via) {
    // Strings only point at another package; the advisory itself is listed there.
    if (typeof via === 'string' || LEVELS[via.severity] < LEVELS.moderate) continue;
    const id = String(via.url).split('/').pop();
    if (EXEMPT[id]) exempted.add(id);
    else blocking.set(id, `${via.severity} ${via.name} ${via.range}: ${via.title} (${via.url})`);
  }
}

for (const id of exempted) console.log(`Exempted ${id}: ${EXEMPT[id]}`);
for (const id of Object.keys(EXEMPT)) {
  if (!exempted.has(id)) console.log(`Exemption ${id} no longer matches anything: remove it.`);
}
if (blocking.size) {
  console.error(`${blocking.size} production advisory(ies) of moderate severity or higher:`);
  for (const line of blocking.values()) console.error(`- ${line}`);
  process.exit(1);
}
console.log('No blocking production advisories.');
