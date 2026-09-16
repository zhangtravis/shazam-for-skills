import { build, type Plugin } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACES = new Set(['pipeline', 'coach', 'supabase-client', 'skill-registry']);

/** Workspace code is bundled; npm libraries retain their installed exact version. */
function runtimeDependencies(root: string): Plugin {
  return { name: 'runtime-dependencies', setup(build) {
    build.onResolve({ filter: /^[^./]/ }, async args => {
      if (args.path.startsWith('node:')) return { path: args.path, external: true };
      const name = args.path.startsWith('@') ? args.path.split('/').slice(0, 2).join('/') : args.path.split('/')[0];
      if (WORKSPACES.has(name)) return undefined;
      const metadata = JSON.parse(await fs.readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
      return { path: `npm:${name}@${metadata.version}${args.path.slice(name.length)}`, external: true };
    });
  } };
}

function bundledSkills(root: string, names: string[]): Plugin {
  return { name: 'bundled-skills', setup(build) {
    build.onResolve({ filter: /^skill-registry$/ }, () => ({ path: 'skills', namespace: 'deployment' }));
    build.onLoad({ filter: /.*/, namespace: 'deployment' }, () => ({
      loader: 'ts', resolveDir: root,
      contents: [
        `import { createBundledRegistry } from './skill-registry/src/bundled.ts';`,
        `export { referencePresentation } from './skill-registry/src/referencePresentation.ts';`,
        `export { toCoachSkillConfig } from './skill-registry/src/coachConfig.ts';`,
        `export { displayReferenceClip } from './skill-registry/src/displayReference.ts';`,
        ...names.map((name, i) => `import skill${i} from './content/skills/${name}';`),
        `export const { loadSkill, listSkillIds } = createBundledRegistry([${names.map((_, i) => `skill${i}`).join(',')}]);`,
      ].join('\n'),
    }));
  } };
}

export async function buildEdgeFunctions(root = ROOT): Promise<void> {
  const names = (await fs.readdir(path.join(root, 'content/skills'))).filter(name => name.endsWith('.json')).sort();
  for (const name of ['api', 'coach-worker']) {
    const result = await build({
      absWorkingDir: root, entryPoints: [`supabase/functions/${name}/index.ts`],
      outfile: `supabase/functions/${name}/dist/index.js`, bundle: true,
      format: 'esm', platform: 'neutral', target: 'es2022', mainFields: ['module', 'main'],
      plugins: [bundledSkills(root, names), runtimeDependencies(root)], metafile: true,
      sourcemap: false,
    });
    const output = Object.values(result.metafile!.outputs)[0];
    console.log(`${name}: ${output.bytes} bytes; ${names.length} bundled skills`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildEdgeFunctions().catch(error => { console.error(error); process.exitCode = 1; });
}
