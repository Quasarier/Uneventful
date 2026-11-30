import { readFile } from 'node:fs/promises';

const reportPath = process.argv[2];
if (!reportPath) {
  console.error('Usage: node scripts/check-zap-findings.mjs <zap-json-report>');
  process.exit(2);
}

const report = JSON.parse((await readFile(reportPath, 'utf8')).replace(/^\uFEFF/, ''));
const sites = Array.isArray(report.site) ? report.site : [];
const alerts = sites.flatMap((site) => (Array.isArray(site.alerts) ? site.alerts : []));
if (sites.length === 0) {
  console.error('ZAP report contained no scanned sites.');
  process.exit(1);
}

const blocking = alerts.filter((alert) => Number(alert.riskcode) >= 2);
const ruleId = (alert) => alert.pluginid ?? alert.pluginId ?? 'unknown';
const byRisk = new Map();
for (const alert of alerts) {
  const risk = String(alert.riskdesc ?? alert.riskcode ?? 'Unknown');
  byRisk.set(risk, (byRisk.get(risk) ?? 0) + 1);
}
console.log(`ZAP alerts reviewed: ${alerts.length}`);
for (const [risk, count] of [...byRisk.entries()].sort(([left], [right]) =>
  left.localeCompare(right),
)) {
  console.log(` - ${risk}: ${count}`);
}
for (const alert of alerts) {
  const risk = String(alert.riskdesc ?? alert.riskcode ?? 'Unknown');
  console.log(`   ${risk}: rule ${ruleId(alert)}: ${alert.name ?? 'Unnamed alert'}`);
}

if (blocking.length > 0) {
  console.error('Blocking Medium/High/Critical ZAP findings:');
  for (const alert of blocking) {
    console.error(` - rule ${ruleId(alert)}: ${alert.name ?? 'Unnamed alert'}`);
  }
  process.exitCode = 1;
}
