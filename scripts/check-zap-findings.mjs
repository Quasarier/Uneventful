import { readFile, writeFile } from 'node:fs/promises';

async function prepareOpenApi(sourcePath, destinationPath, serverUrl) {
  const defaultServerUrl = 'http://localhost:3001/api/v1';
  const source = await readFile(sourcePath, 'utf8');
  if (!source.includes(defaultServerUrl)) {
    throw new Error(`OpenAPI source does not contain the expected server URL: ${defaultServerUrl}`);
  }

  const excludedPaths = new Set(['/auth/google', '/auth/google/callback']);
  const excludedPathsFound = new Set();
  const outputLines = [];
  let inPaths = false;
  let skipPath = false;

  for (const line of source.split(/\r?\n/)) {
    if (line === 'paths:') {
      inPaths = true;
    } else if (line === 'components:') {
      inPaths = false;
      skipPath = false;
    }

    const pathMatch = inPaths ? line.match(/^ {2}(\/[^:]+):$/) : null;
    if (pathMatch?.[1]) {
      skipPath = excludedPaths.has(pathMatch[1]);
      if (skipPath) {
        excludedPathsFound.add(pathMatch[1]);
        continue;
      }
    }
    if (!skipPath) {
      outputLines.push(line);
    }
  }

  if (excludedPathsFound.size !== excludedPaths.size) {
    const missingPaths = [...excludedPaths].filter((path) => !excludedPathsFound.has(path));
    throw new Error(`OpenAPI source is missing expected OAuth path(s): ${missingPaths.join(', ')}`);
  }

  await writeFile(destinationPath, outputLines.join('\n').replace(defaultServerUrl, serverUrl));
}

async function checkReport(reportPath) {
  if (!reportPath) {
    console.error(
      'Usage: node scripts/check-zap-findings.mjs <zap-json-report> | --prepare-openapi <source> <destination> <server-url>',
    );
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
}

const [command, ...args] = process.argv.slice(2);
if (command === '--prepare-openapi') {
  if (args.length !== 3 || args.some((argument) => !argument)) {
    throw new Error(
      'Usage: node scripts/check-zap-findings.mjs --prepare-openapi <source> <destination> <server-url>',
    );
  }
  await prepareOpenApi(args[0], args[1], args[2]);
} else {
  await checkReport(command);
}
