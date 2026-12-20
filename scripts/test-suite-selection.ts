export interface TestSuiteMap {
  suites: Record<string, string[]>;
  fullTestFallback: string[];
}

export interface ChangedSuiteSelection {
  suites: string[];
  full: boolean;
  reasons: string[];
}

function normalizePath(file: string): string {
  return file.replaceAll('\\', '/').replace(/^\.\//, '');
}

function globToRegExp(pattern: string): RegExp {
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    source += /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
  }
  return new RegExp(`${source}$`);
}

function matchesAny(file: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(file));
}

export function selectSuitesForChanges(
  changedFiles: readonly string[],
  classification: Record<string, string[]>,
  sourceMap: TestSuiteMap,
): ChangedSuiteSelection {
  const suites = new Set<string>();
  const reasons: string[] = [];
  let full = false;

  for (const rawFile of changedFiles) {
    const file = normalizePath(rawFile);
    const testSuite = Object.entries(classification).find(([, patterns]) =>
      matchesAny(file, patterns),
    )?.[0];
    if (testSuite) {
      suites.add(testSuite);
      reasons.push(`${file} -> ${testSuite}`);
      continue;
    }

    const matchingSuites = Object.entries(sourceMap.suites)
      .filter(([, patterns]) => matchesAny(file, patterns))
      .map(([suite]) => suite);
    if (matchingSuites.length > 0) {
      for (const suite of matchingSuites) suites.add(suite);
      reasons.push(`${file} -> ${matchingSuites.join(', ')}`);
      continue;
    }

    if (
      file.startsWith('docs/') ||
      file === 'README.md' ||
      file === 'README.zh.md' ||
      file === 'CHANGELOG.md' ||
      file === 'LICENSE'
    ) {
      continue;
    }

    full = true;
    reasons.push(
      matchesAny(file, sourceMap.fullTestFallback)
        ? `${file} -> full test suite (explicit fallback)`
        : `${file} -> full test suite (unmapped change)`,
    );
  }

  return {
    suites: full ? Object.keys(classification).filter((suite) => suite !== 'live') : [...suites],
    full,
    reasons,
  };
}
