export const DAX = 'daxtheduck';

// Marks dax approvals given on behalf of an owner, so they can be told apart from auto-approvals.
export const ON_BEHALF_MARKER = '<!-- approvers:on-behalf -->';

// Accounts that are never requested, on top of the REVIEWER_DENY_LIST Actions variable.
export const BOT_ACCOUNTS = [
    DAX,
    'daxmobile',
];

// Owners on nearly every line of APPROVERS. They are asked only when no more specific owner can review.
export const FALLBACK_OWNERS = [
    '@duckduckgo/config-aor',
    '@duckduckgo/breakage-aor',
    '@duckduckgo/breakage',
    '@duckduckgo/content-scope-scripts-owners',
];

const normalise = (name) => name.toLowerCase();

export function parseOwnersFile(text) {
    const rules = [];
    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const [
            pattern,
            ...owners
        ] = line.split(/\s+/);
        rules.push({ pattern, regex: patternToRegex(pattern), owners: owners.map(normalise) });
    }
    return rules;
}

const OWNER_FORMAT = /^@[a-z0-9-]+(\/[a-z0-9_.-]+)?$/;

// Problems GitHub would report for a CODEOWNERS file, plus patterns that match none of the given files.
export function validateOwnersFile(text, files) {
    const errors = [];
    text.split('\n').forEach((rawLine, index) => {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) return;
        const [
            pattern,
            ...owners
        ] = line.split(/\s+/);
        const where = `line ${index + 1} (${pattern})`;
        if (!owners.length) errors.push(`${where}: no owners`);
        for (const owner of owners) {
            if (!OWNER_FORMAT.test(normalise(owner))) errors.push(`${where}: "${owner}" is not @user or @org/team`);
        }
        const regex = patternToRegex(pattern);
        if (!files.some((file) => regex.test(file))) errors.push(`${where}: matches no files`);
    });
    return errors;
}

// CODEOWNERS uses gitignore rules: a slash anywhere but the end anchors the pattern to the repo root,
// `*` stays within one path segment, `**` crosses segments, and a matched directory covers everything under it.
export function patternToRegex(pattern) {
    const dirOnly = pattern.endsWith('/');
    let body = pattern.replace(/^\//, '').replace(/\/$/, '');
    const anchored = pattern.startsWith('/') || body.includes('/');
    body = body
        .split(/(\*\*\/?|\*|\?)/)
        .map((part) => {
            if (part === '**/') return '(?:.*/)?';
            if (part === '**') return '.*';
            if (part === '*') return '[^/]*';
            if (part === '?') return '[^/]';
            return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        })
        .join('');
    const prefix = anchored ? '^' : '^(?:.*/)?';
    const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
    return new RegExp(prefix + body + suffix);
}

export function ownersFor(rules, file) {
    let owners = null;
    for (const rule of rules) {
        if (rule.regex.test(file)) owners = rule.owners;
    }
    return owners;
}

// Files whose only code owner is dax need an approval from someone listed for them in APPROVERS.
export function filesNeedingApprovers(codeownersRules, files) {
    return files.filter((file) => (ownersFor(codeownersRules, file) || []).includes(`@${DAX}`));
}

// Owners who can approve a file, without dax, which only stands for the auto-approval.
export function humanOwnersFor(approverRules, file) {
    return (ownersFor(approverRules, file) || []).filter((owner) => owner !== `@${DAX}`);
}

export function ownersToResolve(approverRules, files) {
    return [
        ...new Set(files.flatMap((file) => humanOwnersFor(approverRules, file))),
    ];
}

// membersOf maps each owner (a team or a user, lower case with the @) to the lower case logins who belong to it.
function canApprove(approverRules, membersOf, login, file) {
    return humanOwnersFor(approverRules, file).some((owner) => (membersOf.get(owner) || []).includes(normalise(login)));
}

export function uncoveredFiles(approverRules, membersOf, files, logins) {
    return files.filter((file) => !logins.some((login) => canApprove(approverRules, membersOf, login, file)));
}

// Each user's latest approve or request-changes review. Comments do not replace an earlier verdict, as on GitHub.
export function latestReviewStates(reviews) {
    const latest = new Map();
    for (const review of reviews) {
        if (
            !review.user ||
            ![
                'APPROVED',
                'CHANGES_REQUESTED',
                'DISMISSED',
            ].includes(review.state)
        )
            continue;
        latest.set(normalise(review.user.login), review);
    }
    return latest;
}

// Approvals of the head commit, leaving out the author and whoever wrote or pushed that commit, as GitHub does for code owners.
export function approversOfCommit(reviews, headSha, excluded) {
    const skip = new Set([
        ...excluded.map(normalise),
        DAX,
    ]);
    const approvers = [];
    for (const [
        login,
        review,
    ] of latestReviewStates(reviews)) {
        if (skip.has(login)) continue;
        if (review.state === 'APPROVED' && review.commit_id === headSha) approvers.push(login);
    }
    return approvers;
}

// Files on a line with @daxtheduck, which the auto-approval in auto-respond-pr.yml may approve with no human.
export function isAutoApprovable(approverRules, file) {
    return (ownersFor(approverRules, file) || []).includes(`@${DAX}`);
}

// Picks the fewest people to cover every file. Owners of a file other than the fallback teams come first,
// then whoever covers the most files, then whoever has the fewest open review requests.
export function pickReviewers({ approverRules, membersOf, files, excluded, openRequests }) {
    const skip = new Set(
        [
            ...excluded,
        ].map(normalise),
    );
    const candidates = new Set();
    for (const file of files) {
        for (const owner of humanOwnersFor(approverRules, file)) {
            for (const login of membersOf.get(owner) || []) {
                if (!skip.has(login) && !login.endsWith('[bot]')) candidates.add(login);
            }
        }
    }

    const picked = [];
    let remaining = [
        ...files,
    ];
    while (remaining.length) {
        let best = null;
        for (const login of candidates) {
            let covered = 0;
            let specific = 0;
            for (const file of remaining) {
                const owners = humanOwnersFor(approverRules, file).filter((owner) => (membersOf.get(owner) || []).includes(login));
                if (!owners.length) continue;
                covered++;
                if (owners.some((owner) => !FALLBACK_OWNERS.includes(owner))) specific++;
            }
            if (!covered) continue;
            const score = { login, specific, covered, load: openRequests.get(login) || 0 };
            if (!best || compareCandidates(score, best) < 0) best = score;
        }
        if (!best) break;
        picked.push(best.login);
        candidates.delete(best.login);
        remaining = uncoveredFiles(approverRules, membersOf, remaining, [
            best.login,
        ]);
    }
    return { reviewers: picked, unassignable: remaining };
}

function compareCandidates(a, b) {
    return b.specific - a.specific || b.covered - a.covered || a.load - b.load || a.login.localeCompare(b.login);
}

export function parseDenyList(value) {
    return (value || '')
        .split(/[\s,]+/)
        .map((login) => normalise(login.replace(/^@/, '')))
        .filter(Boolean);
}
