'use strict';
/**
 * 无界面自检：跑 12 秒采集，打印每条采样，验证电池 / CPU / 估算链路是否正常。
 */
const path = require('path');
const fs = require('fs');
const { Settings } = require('../src/settings');
const { History } = require('../src/history');
const { Collector } = require('../src/collector');

const dataDir = path.join(__dirname, '..', '.probe-data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const settings = new Settings(path.join(dataDir, 'settings.json'));
const history = new History(path.join(dataDir, 'history'), settings);

(async () => {
  await history.init();
  const collector = new Collector({ settings, history });
  let count = 0;
  collector.on('sample', (s) => {
    count += 1;
    console.log(JSON.stringify({
      t: new Date(s.t).toISOString().slice(11, 19),
      w: s.watts,
      src: s.source,
      cpu: s.cpu,
      bright: s.brightness,
      batt: s.battery,
      parts: s.est,
      measured: s.measured,
      apps: s.apps ? s.apps.slice(0, 4) : null,
      sessionWh: s.sessionWh,
      todayWh: s.today.wh,
    }));
  });
  collector.on('error', (err) => console.error('ERR', err.message));
  collector.start();
  setTimeout(() => {
    collector.stop();
    console.log('SAMPLES=' + count);
    process.exit(count > 0 ? 0 : 2);
  }, Number(process.env.PROBE_MS || 12000));
})();