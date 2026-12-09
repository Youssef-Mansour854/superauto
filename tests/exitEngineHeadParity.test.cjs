const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LIVE_EXIT_POLICY, runExitEngine } = require('../.shadow-build/lib/exitEngine.js');

const originalSource = execFileSync('git', ['show', 'HEAD:lib/exitEngine.ts'], {
  cwd: process.cwd(),
  encoding: 'utf8'
});
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exit-engine-head-parity-'));
const sourceFile = path.join(tempDir, 'exitEngine.ts');
const compiledFile = path.join(tempDir, 'exitEngine.js');
const configFile = path.join(tempDir, 'tsconfig.json');
let runOriginalExitEngine;
try {
  fs.writeFileSync(sourceFile, originalSource, 'utf8');
  fs.writeFileSync(configFile, JSON.stringify({
    compilerOptions: {
      target: 'ES2020',
      module: 'CommonJS',
      skipLibCheck: true,
      outDir: tempDir,
      types: []
    },
    files: [sourceFile]
  }), 'utf8');
  execFileSync(process.execPath, [
    path.join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc'),
    '--project', configFile
  ], { cwd: process.cwd(), stdio: 'pipe' });
  runOriginalExitEngine = require(compiledFile).runExitEngine;
  assert.equal(typeof runOriginalExitEngine, 'function');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

const fiveMinutes = 5 * 60 * 1000;
const entryTimestamp = Date.parse('2026-11-30T12:00:00Z');
function candle(index, open, high, low, close) {
  const openTime = entryTimestamp + index * fiveMinutes;
  return { openTime, closeTime: openTime + fiveMinutes, open, high, low, close };
}

const scenarios = [
  {
    input: {
      action: 'BUY',
      entryPrice: 100,
      tpPrice: 110,
      initialSl: 97,
      atr: 2,
      entryTimestamp,
      policy: LIVE_EXIT_POLICY
    },
    candles: [candle(0, 100, 111, 96, 100)]
  },
  {
    input: {
      action: 'BUY',
      entryPrice: 100,
      tpPrice: 110,
      initialSl: 97,
      atr: 2,
      entryTimestamp,
      policy: LIVE_EXIT_POLICY
    },
    candles: [
      candle(0, 100, 109, 99, 108),
      candle(1, 107, 109, 106, 107)
    ]
  },
  {
    input: {
      action: 'BUY',
      entryPrice: 100,
      tpPrice: 110,
      initialSl: 90,
      atr: 2,
      hardStopMultiplier: 3,
      entryTimestamp,
      policy: LIVE_EXIT_POLICY
    },
    candles: [candle(0, 100, 102, 93, 96)]
  },
  {
    input: {
      action: 'SELL',
      entryPrice: 100,
      tpPrice: 90,
      initialSl: 103,
      atr: 2,
      entryTimestamp,
      policy: {
        breakevenAtProgress: 0.5,
        breakevenBufferPoints: 0.25,
        tiers: [{ progress: 0.65, pointsTrigger: 3.5, lockFraction: 0.4, minLockPoints: 2.5 }],
        timeStopMinutes: 120
      }
    },
    candles: [
      candle(0, 100, 101, 92, 94),
      candle(1, 94, 94.5, 93.5, 94)
    ]
  }
];

for (const [index, scenario] of scenarios.entries()) {
  assert.deepEqual(
    runExitEngine(scenario.input, scenario.candles),
    runOriginalExitEngine(scenario.input, scenario.candles),
    `current engine differs from git HEAD on replay scenario ${index + 1}`
  );
}

console.log(`PASS: current exit engine matches git HEAD for ${scenarios.length} same-candle, breakeven/lock, and hard-stop replays.`);
