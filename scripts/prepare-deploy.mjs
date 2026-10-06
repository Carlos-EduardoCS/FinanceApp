import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const PROJECT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE_FILES = ['server.mjs', 'storage', 'dist', 'package.json', 'package-lock.json', 'vercel.json'];

/** A fresh source tree prevents file tracing from finding local databases or credentials. */
export async function prepareDeployment(root = PROJECT_DIR) {
  const projectRoot = resolve(root);
  const destination = join(projectRoot, 'work', `vercel-deploy-${randomUUID()}`);
  await mkdir(destination, { recursive: true });
  for (const name of SOURCE_FILES) await cp(join(projectRoot, name), join(destination, name), { recursive: true });
  await writeFile(join(destination, '.vercelignore'), 'data/\n*.sqlite*\n.env*\n.cache/\nbackups/\n');
  try {
    const sourceLink = JSON.parse(await readFile(join(projectRoot, '.vercel', 'project.json'), 'utf8'));
    if (typeof sourceLink.projectId !== 'string' || typeof sourceLink.orgId !== 'string') throw new Error();
    await mkdir(join(destination, '.vercel'));
    await writeFile(join(destination, '.vercel', 'project.json'), JSON.stringify({ projectId: sourceLink.projectId, orgId: sourceLink.orgId, ...(typeof sourceLink.projectName === 'string' ? { projectName: sourceLink.projectName } : {}) }));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Não foi possível ler o vínculo do projeto na Vercel.');
  }
  return destination;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const destination = await prepareDeployment();
    console.log('Pasta de publicação preparada, sem banco local nem credenciais:');
    console.log(destination);
  } catch {
    console.error('Não foi possível preparar os arquivos de publicação. Confira os arquivos do projeto e tente novamente.');
    process.exitCode = 1;
  }
}
