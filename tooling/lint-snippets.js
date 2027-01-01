// Lints a snippet as if it were a file in the repository, for the tests of the lint rules.
import { join } from 'node:path';

import { ESLint } from 'eslint';

const repository_root = join(import.meta.dirname, '..');

export const GLOBAL = 'no-restricted-globals';
export const IMPORT = '@typescript-eslint/no-restricted-imports';
export const PROPERTY = 'no-restricted-properties';
export const SYNTAX = 'no-restricted-syntax';

/** A function that gives the rules a snippet breaks: of the repository's config, or a given one. */
export function linter(config) {
  const given = config && { overrideConfigFile: true, overrideConfig: config };
  const eslint = new ESLint({ cwd: repository_root, ...given });
  return async (code, path) => {
    const [report] = await eslint.lintText(code, { filePath: join(repository_root, path) });
    return report.messages.map(({ ruleId, message }) => ruleId ?? message);
  };
}
