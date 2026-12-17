import { createDemoApplication, createLearningApplication } from './bootstrap.ts';
import { runCli } from './cli/cli.ts';
import { configureNetwork } from './adapters/network.ts';

await configureNetwork();

const args = process.argv.slice(2);
if (args.some((arg) => !['--json', '--interface-demo'].includes(arg))) {
  console.error('用法：npm start -- [--json] [--interface-demo]');
  process.exitCode = 1;
} else {
  const provider = process.env.TEACHER_MODEL_PROVIDER;
  const model = process.env.TEACHER_MODEL_ID;
  if (Boolean(provider) !== Boolean(model)) {
    console.error('TEACHER_MODEL_PROVIDER 与 TEACHER_MODEL_ID 必须同时设置。'); process.exitCode = 1;
  } else try { await runCli(args.includes('--interface-demo') ? createDemoApplication(process.env.TEACHER_DATA_ROOT) : createLearningApplication(process.env.TEACHER_DATA_ROOT, provider && model ? { model: { provider, model } } : {}), process.stdin, process.stdout, args.includes('--json')); }
  catch { console.error('CLI 运行失败。'); process.exitCode = 1; }
}
