import assert from 'node:assert/strict';
import { getEntryFilterModes } from '../lib/entryFilters';
import {
  createStrategyConfigSnapshot,
  hashStrategyConfig,
  registerStrategyVersion,
  type StrategyConfigSnapshot,
  type StrategyVersionCreateInput,
  type StrategyVersionRegistry
} from '../lib/strategyVersion';

class MockStrategyVersionRegistry implements StrategyVersionRegistry {
  readonly rows: StrategyVersionCreateInput[];

  constructor(rows: StrategyVersionCreateInput[] = []) {
    this.rows = [...rows];
  }

  async findByConfigHash(configHash: string): Promise<{ version: string } | null> {
    const row = this.rows.find(candidate => candidate.configHash === configHash);
    return row ? { version: row.version } : null;
  }

  async listVersions(): Promise<Array<{ version?: string }>> {
    return this.rows.map(({ version }) => ({ version }));
  }

  async create(input: StrategyVersionCreateInput): Promise<{ version: string }> {
    this.rows.push(input);
    return { version: input.version };
  }
}

function configWithModes(filterModes = getEntryFilterModes()): StrategyConfigSnapshot {
  return createStrategyConfigSnapshot(filterModes, 'CURRENT', 'touch-v1');
}

async function main(): Promise<void> {
  const defaultConfig = configWithModes();

  const emptyRegistry = new MockStrategyVersionRegistry();
  const firstVersion = await registerStrategyVersion(defaultConfig, 'initial configuration', emptyRegistry);
  assert.equal(firstVersion.strategyVersion, 'filters-1');
  assert.equal(emptyRegistry.rows.length, 1);
  console.log('PASS empty mocked registry assigns filters-1 and creates one version');

  const differentHashRegistry = new MockStrategyVersionRegistry([
    {
      version: 'filters-1',
      configHash: 'previous-config',
      startedAt: new Date('2026-01-01T00:00:00Z'),
      config: defaultConfig,
      description: 'previous configuration'
    }
  ]);
  const secondVersion = await registerStrategyVersion(defaultConfig, 'new configuration', differentHashRegistry);
  assert.equal(secondVersion.strategyVersion, 'filters-2');
  assert.equal(differentHashRegistry.rows.length, 2);
  console.log('PASS filters-1 with a different config hash assigns filters-2');

  const configHash = hashStrategyConfig(defaultConfig);
  const sameHashRegistry = new MockStrategyVersionRegistry([
    {
      version: 'filters-1',
      configHash: 'previous-config',
      startedAt: new Date('2026-01-01T00:00:00Z'),
      config: defaultConfig,
      description: 'previous configuration'
    },
    {
      version: 'filters-2',
      configHash,
      startedAt: new Date('2026-02-01T00:00:00Z'),
      config: defaultConfig,
      description: 'current configuration'
    }
  ]);
  const reusedVersion = await registerStrategyVersion(defaultConfig, 'same configuration', sameHashRegistry);
  assert.equal(reusedVersion.strategyVersion, 'filters-2');
  assert.equal(sameHashRegistry.rows.length, 2);
  console.log('PASS matching filters-2 config hash reuses the version without creating a row');

  const changedConfig = configWithModes({
    ...getEntryFilterModes(),
    CROSSOVER_ANY_SESSION: 'shadow'
  });
  assert.notEqual(hashStrategyConfig(changedConfig), configHash);
  const nextVersion = await registerStrategyVersion(changedConfig, 'changed filter mode', sameHashRegistry);
  assert.equal(nextVersion.strategyVersion, 'filters-3');
  assert.equal(sameHashRegistry.rows.length, 3);
  console.log('PASS a changed filter mode gets the next monotonic label, filters-3');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
