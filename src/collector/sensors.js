'use strict';
/**
 * LibreHardwareMonitor 传感器读取（可选数据源）。
 *
 * LHM 默认在 http://localhost:8085/data.json 暴露传感器树。
 * 我们不依赖它，但检测到它时可以用真实的 CPU / GPU 封装功率校准估算。
 */

const DEFAULT_URL = 'http://127.0.0.1:8085/data.json';

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  const children = node.Children || node.children;
  if (Array.isArray(children)) children.forEach((c) => walk(c, visit));
}

function parseWatts(value) {
  if (typeof value !== 'string') return null;
  const m = value.replace(',', '.').match(/(-?\d+(?:\.\d+)?)\s*W/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function extractSensors(tree) {
  const found = { cpuPackageW: null, gpuPackageW: null, all: [] };
  walk(tree, (node) => {
    const text = String(node.Text || node.text || '');
    const value = node.Value !== undefined ? node.Value : node.value;
    const watts = parseWatts(value);
    if (watts === null) return;
    found.all.push({ name: text, watts });
    if (found.cpuPackageW === null && /cpu package/i.test(text)) found.cpuPackageW = watts;
    if (found.gpuPackageW === null && /(gpu package|gpu power|gpu core power)/i.test(text)) found.gpuPackageW = watts;
  });
  return found;
}

async function probe(url = DEFAULT_URL) {
  const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const tree = await res.json();
  const sensors = extractSensors(tree);
  sensors.totalW = sensors.all.length
    ? Math.round(sensors.all.reduce((s, x) => s + Math.max(0, x.watts), 0) * 10) / 10
    : null;
  return sensors;
}

module.exports = { probe, extractSensors, parseWatts, DEFAULT_URL };
