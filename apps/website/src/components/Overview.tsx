import { type ReactNode, useEffect } from 'react';

type Support = 'y' | 'n' | 'p';

interface Row {
  readonly label: ReactNode;
  /** charlotte, Changesets, knope, release-please, semantic-release. */
  readonly cells: ReadonlyArray<readonly [Support | undefined, string]>;
}

const TOOLS = ['Changesets', 'knope', 'release-please', 'semantic-release'];

/** Checked against each tool's own docs on 10 December 2026. */
const ROWS: ReadonlyArray<Row> = [
  {
    label: 'What sets the bump',
    cells: [
      [undefined, 'Change files'],
      [undefined, 'Change files'],
      [undefined, 'Change files or commits'],
      [undefined, 'Commit messages'],
      [undefined, 'Commit messages'],
    ],
  },
  {
    label: 'A version line per product',
    cells: [
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['p', 'Plugins'],
    ],
  },
  {
    label: (
      <>
        Version files beyond <code>package.json</code>
      </>
    ),
    cells: [
      ['y', 'Yes: Zig, CMake, Expo'],
      ['n', 'No'],
      ['y', 'Yes, many, and any by regex'],
      ['y', 'Yes, many'],
      ['p', 'Plugins'],
    ],
  },
  {
    label: 'Publishes to npm',
    cells: [
      ['y', 'Yes: a deploy target that runs npm publish, from CI'],
      ['y', 'Yes'],
      ['p', 'A command step'],
      ['n', 'No'],
      ['y', 'Yes'],
    ],
  },
  {
    label: 'Prereleases',
    cells: [
      ['y', 'Yes: stages per product, set in the config'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['y', 'Yes'],
    ],
  },
  {
    label: (
      <>
        Releases dependents too
        <span className="row-hint">
          Package A uses package B from the same repo: releasing B bumps A and releases it.
        </span>
      </>
    ),
    cells: [
      ['n', 'No'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['y', 'Yes'],
      ['p', 'Plugins'],
    ],
  },
  {
    label: 'Runs and gates deploys',
    cells: [
      ['y', 'Yes'],
      ['n', 'No'],
      ['p', 'Runs, no gates'],
      ['n', 'No'],
      ['p', 'Runs, no gates'],
    ],
  },
  {
    label: "Records what's live",
    cells: [
      ['y', 'Yes'],
      ['n', 'No'],
      ['n', 'No'],
      ['n', 'No'],
      ['n', 'No'],
    ],
  },
  {
    label: 'Maturity',
    cells: [
      [undefined, 'Proof of concept'],
      [undefined, 'Widely used'],
      [undefined, 'v0.24'],
      [undefined, 'Widely used'],
      [undefined, 'Widely used'],
    ],
  },
];

/** Colours a leading Yes/No/Plugins and leaves the rest plain. */
function Cell({ support, text }: { support: Support | undefined; text: string }) {
  if (!support) return <>{text}</>;
  const [head, ...rest] = text.split(/(?=[:,] )/);
  return (
    <>
      <span className={support}>{head}</span>
      {rest.join('')}
    </>
  );
}

function Compare() {
  return (
    <section className="overview-section" id="compare">
      <h2>Next to the usual tools</h2>
      <p className="scroll-hint">Scroll the table sideways for the other tools.</p>
      <div className="table-wrap">
        <table className="compare">
          <thead>
            <tr>
              <th scope="col" />
              <th scope="col" className="us">
                charlotte
              </th>
              {TOOLS.map((tool) => (
                <th scope="col" key={tool}>
                  {tool}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row, i) => (
              <tr key={i}>
                <th scope="row">{row.label}</th>
                {row.cells.map(([support, text], j) => (
                  <td key={j} className={j === 0 ? 'us' : undefined}>
                    <Cell support={support} text={text} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="table-key">Checked against each tool's own docs on 10 December 2026.</p>
    </section>
  );
}

/** The landing page. Every number on it is from the co-op's monorepo, where charlotte runs. */
export function Overview({ section }: { section: string | undefined }) {
  useEffect(() => {
    const target = section ? document.getElementById(section) : null;
    if (target) target.scrollIntoView({ block: 'start' });
    else window.scrollTo({ top: 0 });
  }, [section]);

  return (
    <>
      <section className="hero">
        <div>
          <h1>charlotte</h1>
          <p className="hero-lead">
            Releases and deploys for every product in a monorepo, each on its own version line.
          </p>
          <ul className="hero-steps">
            <li>
              <span aria-hidden="true">📝</span>Pull requests carry short change files.
            </li>
            <li>
              <span aria-hidden="true">🏷️</span>A release bumps the version, writes the changelog
              and tags it.
            </li>
            <li>
              <span aria-hidden="true">🚀</span>A deploy runs the product's own command and keeps
              track of what's live.
            </li>
          </ul>
          <p className="status-note">
            <strong>Proof of concept.</strong> Unreleased, not on npm. In our private monorepo: 29
            products configured, one real release cut, one production and two staging deploys
            recorded.
          </p>
          <div className="hero-actions">
            <a className="button-primary" href="#introduction">
              Read the docs
            </a>
            <a className="button-secondary" href="#compare">
              Compare
            </a>
          </div>
        </div>
        <pre className="terminal wrap" title="Real output from our monorepo">
          <code>
            <span className="out-prompt">
              $ yarn charlotte version lite-invoice-mobile --dry-run
            </span>
            {'\nDry run: Lite Invoice 1.38.6 → '}
            <span className="out-add">1.38.7</span>
            {' (patch), tag '}
            <span className="out-change">lite-invoice-mobile-v1.38.7</span>
            {
              '\n\n- A double tap on Edit, Add client or Add item now opens one screen instead of two.\n\n'
            }
            <span className="out-prompt">
              $ yarn charlotte deploy lite-invoice-mobile production --target stores --dry-run
            </span>
            {
              '\n🚀 charlotte deploy (dry run)  Lite Invoice mobile app (lite-invoice-mobile) → production, target stores\n  📌 commit       2692711f646d on main\n  '
            }
            <span className="out-add">✅ from</span>
            {'         anywhere\n  '}
            <span className="out-refuse">❌ release tag</span>
            {
              '  production deploys only from a release tag (lite-invoice-mobile-v<version>); this commit has none\n'
            }
            <span className="out-refuse">🚫 charlotte refused: nothing was run or recorded</span>
          </code>
        </pre>
      </section>

      <section className="overview-section" id="how-it-works">
        <h2>How it works</h2>
        <ol className="flow">
          <li>
            <h3>Change file</h3>
            <p>
              Products, <code>patch</code>/<code>minor</code>/<code>major</code>/<code>none</code>,
              and the note users read. The pull-request check fails without one.
            </p>
          </li>
          <li>
            <h3>Cut</h3>
            <p>
              Bumps every version file (<code>package.json</code>, <code>build.zig.zon</code>,{' '}
              <code>CMakeLists.txt</code>, <code>app.json</code>), writes the changelog, tags.
            </p>
          </li>
          <li>
            <h3>Deploy</h3>
            <p>
              Runs the product's own command. Production only from the newest tag;{' '}
              <code>--rollback</code> redeploys an older one.
            </p>
          </li>
          <li>
            <h3>Record</h3>
            <p>
              Production: what's live, in <code>.charlotte/deploys/&lt;product&gt;.json</code>.
              Staging: a git ref per product.
            </p>
          </li>
        </ol>

        <div className="examples">
          <figure>
            <figcaption>A real change file</figcaption>
            <pre className="code wrap">
              <code>
                <span className="out-dim">---</span>
                {'\n'}
                <span className="out-change">lite-invoice-mobile</span>
                {': patch\n'}
                <span className="out-dim">---</span>
                {
                  '\nA double tap on Edit, Add client or Add item now opens one screen instead of two.'
                }
              </code>
            </pre>
          </figure>
          <figure>
            <figcaption>
              A real product in <code>.charlotte/config.json</code> (commands and adapters trimmed)
            </figcaption>
            <pre className="code">
              <code>
                {`"lite-invoice-web": {
  "paths": [
    "apps/lite-invoice-web/**",
    "packages/lite-invoice-web-features/**",
    "packages/invoice-view/**"
  ],
  "versionFiles": [
    { "file": "apps/lite-invoice-web/package.json",
      "format": "json" }
  ],
  "changelog": "apps/lite-invoice-web/CHANGELOG.md",
  "patch": "always",
  "deploy": {
    "site": {
      "staging": { "command": [`}
                <span className="out-dim">…</span>
                {`] },
      "production": { "command": [`}
                <span className="out-dim">…</span>
                {`], "from": "ci" },
      "dependsOn": [{ "product": "lite-invoice-db",
                      "target": "migrations" }]
    }
  }
}`}
              </code>
            </pre>
          </figure>
        </div>
      </section>

      <section className="overview-section" id="building-blocks">
        <h2>Three building blocks</h2>
        <p className="section-lead">General pieces in place of rules for one kind of app.</p>
        <div className="blocks">
          <article className="block">
            <h3>Bump conditions</h3>
            <p>
              A script says "this release must be at least a minor": by its exit code, or because
              the value it prints changed since the last release. Change files still set the size;
              charlotte refuses if they ask for less.
            </p>
          </article>
          <article className="block">
            <h3>Derived version fields</h3>
            <p>
              A version file can hold a value made from the version, such as{' '}
              <code>runtimeVersion</code> = <code>{'{major}.{minor}.0'}</code> or a store build
              number.
            </p>
          </article>
          <article className="block">
            <h3>Deploy dependencies with ranges</h3>
            <p>
              A target needs another live at a matching version, between products or targets of one
              product.
            </p>
          </article>
        </div>
        <div className="recipe">
          <h3>Example: over-the-air updates for an Expo app</h3>
          <ul>
            <li>A minor condition: the native fingerprint changed since the last release.</li>
            <li>
              <code>runtimeVersion</code> = <code>{'{major}.{minor}.0'}</code>, so a patch reaches
              the same builds.
            </li>
            <li>
              The <code>ota</code> target needs the <code>stores</code> target live at the same
              major.minor.
            </li>
          </ul>
          <p>
            <a href="#recipe-expo-over-the-air-updates">The recipe, with its config</a>
          </p>
        </div>
      </section>

      <Compare />

      <section className="overview-section" id="where-it-stops">
        <h2>Where it stops</h2>
        <ul>
          <li>
            The record isn't checked against the live services; a deploy outside charlotte makes it
            wrong.
          </li>
          <li>GitHub is the only forge.</li>
          <li>One user, first merged on 9 December 2026.</li>
        </ul>
      </section>
    </>
  );
}
