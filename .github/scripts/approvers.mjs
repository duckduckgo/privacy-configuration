/** @typedef {{ pattern: string, regex: RegExp, owners: string[] }} OwnersRule */
/**
 * @typedef {object} Review
 * @property {number} [id]
 * @property {{ login: string } | null} user
 * @property {string} state
 * @property {string | null} [commit_id]
 * @property {string | null} [body]
 */
/**
 * Each owner, a team or a user written in lower case with its leading at sign, to the lower case logins in it.
 * @typedef {Map<string, string[]>} MembersOf
 */

export const DAX = 'daxtheduck';

// Marks dax approvals given on behalf of an owner, so they can be told apart from auto-approvals.
export const ON_BEHALF_MARKER = '<!-- approvers:on-behalf -->';

// Marks on-behalf approvals of a head that only rebases the commit the owner approved.
export const REBASED_MARKER = '<!-- approvers:rebased -->';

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

/** @param {string} name */
const normalise = (name) => name.toLowerCase();

/**
 * @param {string} text
 * @returns {OwnersRule[]}
 */
export function parseOwnersFile(text) {
    /** @type {OwnersRule[]} */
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
/**
 * @param {string} text
 * @param {string[]} files
 * @returns {string[]}
 */
export function validateOwnersFile(text, files) {
    /** @type {string[]} */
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
/**
 * @param {string} pattern
 * @returns {RegExp}
 */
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

/**
 * @param {OwnersRule[]} rules
 * @param {string} file
 * @returns {string[] | null}
 */
export function ownersFor(rules, file) {
    /** @type {string[] | null} */
    let owners = null;
    for (const rule of rules) {
        if (rule.regex.test(file)) owners = rule.owners;
    }
    return owners;
}

// Files whose only code owner is dax need an approval from someone listed for them in APPROVERS.
/**
 * @param {OwnersRule[]} codeownersRules
 * @param {string[]} files
 */
export function filesNeedingApprovers(codeownersRules, files) {
    return files.filter((file) => (ownersFor(codeownersRules, file) || []).includes(`@${DAX}`));
}

// Owners who can approve a file, without dax, which only stands for the auto-approval.
/**
 * @param {OwnersRule[]} approverRules
 * @param {string} file
 * @returns {string[]}
 */
export function humanOwnersFor(approverRules, file) {
    return (ownersFor(approverRules, file) || []).filter((owner) => owner !== `@${DAX}`);
}

/**
 * @param {OwnersRule[]} approverRules
 * @param {string[]} files
 * @returns {string[]}
 */
export function ownersToResolve(approverRules, files) {
    return [
        ...new Set(files.flatMap((file) => humanOwnersFor(approverRules, file))),
    ];
}

/**
 * @param {OwnersRule[]} approverRules
 * @param {MembersOf} membersOf
 * @param {string} login
 * @param {string} file
 */
function canApprove(approverRules, membersOf, login, file) {
    return humanOwnersFor(approverRules, file).some((owner) => (membersOf.get(owner) || []).includes(normalise(login)));
}

/**
 * @param {OwnersRule[]} approverRules
 * @param {MembersOf} membersOf
 * @param {string[]} files
 * @param {string[]} logins
 * @returns {string[]}
 */
export function uncoveredFiles(approverRules, membersOf, files, logins) {
    return files.filter((file) => !logins.some((login) => canApprove(approverRules, membersOf, login, file)));
}

// Each user's latest approve or request-changes review. Comments do not replace an earlier verdict, as on GitHub.
/**
 * @param {Review[]} reviews
 * @returns {Map<string, Review>}
 */
export function latestReviewStates(reviews) {
    /** @type {Map<string, Review>} */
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
/**
 * @param {Review[]} reviews
 * @param {string} headSha
 * @param {string[]} excluded
 * @returns {string[]}
 */
export function approversOfCommit(reviews, headSha, excluded) {
    const skip = new Set([
        ...excluded.map(normalise),
        DAX,
    ]);
    /** @type {string[]} */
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

// Approvals GitHub dismissed because new commits were pushed. A person dismissing a review must give a message,
// and a push gives none and records the commit.
/**
 * @param {{ event: string, dismissed_review?: { state: string, review_id: number, dismissal_message?: string | null, dismissal_commit_id?: string | null } }[]} events
 * @returns {Set<number>} review ids
 */
export function pushDismissedApprovals(events) {
    /** @type {Set<number>} */
    const ids = new Set();
    for (const event of events) {
        const dismissed = event.event === 'review_dismissed' ? event.dismissed_review : undefined;
        if (dismissed?.state === 'approved' && dismissed.dismissal_commit_id && !dismissed.dismissal_message) ids.add(dismissed.review_id);
    }
    return ids;
}

// Each person whose latest verdict approves a commit other than the head, still approved or dismissed by a push,
// with that commit. Leaves out the same people as approversOfCommit.
/**
 * @param {Review[]} reviews
 * @param {string} headSha
 * @param {string[]} excluded
 * @param {Set<number>} pushDismissed - from pushDismissedApprovals
 * @returns {[string, string][]} login and approved commit
 */
export function earlierApprovals(reviews, headSha, excluded, pushDismissed) {
    const skip = new Set([
        ...excluded.map(normalise),
        DAX,
    ]);
    /** @type {[string, string][]} */
    const found = [];
    for (const [
        login,
        review,
    ] of latestReviewStates(reviews)) {
        if (skip.has(login) || !review.commit_id || review.commit_id === headSha) continue;
        if (review.state === 'APPROVED' || (review.state === 'DISMISSED' && review.id !== undefined && pushDismissed.has(review.id))) {
            found.push([
                login,
                review.commit_id,
            ]);
        }
    }
    return found;
}

// JSON files on a line with @daxtheduck, which dax may approve with no human. Nothing else is ever auto-approved.
/**
 * @param {OwnersRule[]} approverRules
 * @param {string} file
 */
export function isAutoApprovable(approverRules, file) {
    return file.endsWith('.json') && (ownersFor(approverRules, file) || []).includes(`@${DAX}`);
}

// Picks the fewest people to cover every file. Owners of a file other than the fallback teams come first,
// then whoever covers the most files, then whoever has the fewest open review requests.
/**
 * @param {{ approverRules: OwnersRule[], membersOf: MembersOf, files: string[], excluded: string[], openRequests: Map<string, number> }} options
 * @returns {{ reviewers: string[], unassignable: string[] }}
 */
export function pickReviewers({ approverRules, membersOf, files, excluded, openRequests }) {
    const skip = new Set(
        [
            ...excluded,
        ].map(normalise),
    );
    /** @type {Set<string>} */
    const candidates = new Set();
    for (const file of files) {
        for (const owner of humanOwnersFor(approverRules, file)) {
            for (const login of membersOf.get(owner) || []) {
                if (!skip.has(login) && !login.endsWith('[bot]')) candidates.add(login);
            }
        }
    }

    /** @type {string[]} */
    const picked = [];
    let remaining = [
        ...files,
    ];
    while (remaining.length) {
        /** @type {Candidate | null} */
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

/**
 * @typedef {{ login: string, specific: number, covered: number, load: number }} Candidate
 * @param {Candidate} a
 * @param {Candidate} b
 */
function compareCandidates(a, b) {
    return b.specific - a.specific || b.covered - a.covered || a.load - b.load || a.login.localeCompare(b.login);
}

/**
 * @param {string | undefined} value
 * @returns {string[]}
 */
export function parseDenyList(value) {
    return (value || '')
        .split(/[\s,]+/)
        .map((login) => normalise(login.replace(/^@/, '')))
        .filter(Boolean);
}
