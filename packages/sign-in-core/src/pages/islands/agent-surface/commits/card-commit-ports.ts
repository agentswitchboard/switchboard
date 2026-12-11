import type {
	CardDeclaration,
	ComposerDestination,
} from '@agent-collaboration/switchboard-auth-ui';

/** A draft's values by field id, as the declaration parsed them. */
export type CardValues = Readonly<Record<string, string>>;

/** What a commit did, as the server said (program-design `#contracts`). */
export type CommitOutcome =
	| { readonly kind: 'committed' }
	/** The server said no (name in use, conflict, refused); the draft keeps its values and the message. */
	| { readonly kind: 'rejected'; readonly message: string; readonly nextAttemptNeedsNewId: boolean }
	/** No answer: settle it, or repeat it with the same attempt id, before anything else (R19). */
	| { readonly kind: 'unconfirmed' }
	/** The action runs only on that page: hand the prepared card to it (R9). */
	| { readonly kind: 'needs-page'; readonly page: ComposerDestination }
	/** What the card acts on is gone: the card becomes No longer available. */
	| { readonly kind: 'target-gone' };

/**
 * One card kind's commit, supplied by the host and run only from the person's press. `run` calls
 * the page's real mutation with the attempt id as its operation id; `settle` finds out what an
 * earlier attempt did after a page load or a lost answer.
 */
export interface CardCommitPort {
	readonly run: (values: CardValues, attemptId: string) => Promise<CommitOutcome>;
	readonly settle: (attemptId: string) => Promise<CommitOutcome>;
}

/** `CardDraft.commitAttempt`: saved before the port is called (D30). */
export interface CardCommitAttempt {
	readonly actionId: string;
	readonly attemptId: string;
}

/** Why a press ran no commit at all. */
export type DeclaredCardCommitRefusal =
	| { readonly kind: 'unknown-action'; readonly actionId: string }
	/** A view action changes what the page shows; it never goes through a commit port. */
	| { readonly kind: 'not-a-commit-action'; readonly actionId: string }
	| { readonly kind: 'invalid-value'; readonly fieldId: string; readonly label: string }
	/** The attempt could not be saved first, so nothing was sent (D30). */
	| { readonly kind: 'attempt-not-saved' };

export type DeclaredCardCommitResult =
	| { readonly kind: 'not-run'; readonly refusal: DeclaredCardCommitRefusal }
	| {
			readonly kind: 'ran';
			readonly attempt: CardCommitAttempt;
			readonly outcome: CommitOutcome;
	  };

function parseDeclaredValues(
	declaration: CardDeclaration,
	values: CardValues,
):
	| { readonly kind: 'parsed'; readonly values: CardValues }
	| { readonly kind: 'invalid'; readonly fieldId: string; readonly label: string } {
	const parsed: Record<string, string> = {};
	for (const field of declaration.fields) {
		const raw = Object.hasOwn(values, field.fieldId) ? values[field.fieldId] : undefined;
		const result = field.valueSchema.safeParse(raw ?? '');
		if (!result.success) return { kind: 'invalid', fieldId: field.fieldId, label: field.label };
		parsed[field.fieldId] = result.data;
	}
	return { kind: 'parsed', values: parsed };
}

/**
 * The person pressed a commit action. Only declared commit actions run, only with values the
 * declaration accepts, and only after the attempt is saved (D30): a page load mid-commit then
 * finds the attempt and settles it instead of sending a second one (R19). The attempt id is reused
 * when the last attempt for this action may be repeated safely; a fresh one is drawn otherwise.
 */
export async function runDeclaredCardCommit(props: {
	readonly declaration: CardDeclaration;
	readonly actionId: string;
	readonly values: CardValues;
	/** The saved attempt whose outcome allows repeating it with the same id, or null. */
	readonly reusableAttempt: CardCommitAttempt | null;
	/** A fresh UUIDv7: the mutation's operation id. */
	readonly nextAttemptId: () => string;
	readonly saveCommitAttempt: (attempt: CardCommitAttempt) => Promise<void>;
	readonly port: CardCommitPort;
}): Promise<DeclaredCardCommitResult> {
	const action = props.declaration.actions.find(
		(candidate) => candidate.actionId === props.actionId,
	);
	if (action === undefined) {
		return { kind: 'not-run', refusal: { kind: 'unknown-action', actionId: props.actionId } };
	}
	if (action.effect !== 'commit') {
		return { kind: 'not-run', refusal: { kind: 'not-a-commit-action', actionId: props.actionId } };
	}
	const parsed = parseDeclaredValues(props.declaration, props.values);
	if (parsed.kind === 'invalid') {
		return {
			kind: 'not-run',
			refusal: { kind: 'invalid-value', fieldId: parsed.fieldId, label: parsed.label },
		};
	}
	const attempt: CardCommitAttempt =
		props.reusableAttempt?.actionId === action.actionId
			? props.reusableAttempt
			: { actionId: action.actionId, attemptId: props.nextAttemptId() };
	try {
		await props.saveCommitAttempt(attempt);
	} catch {
		return { kind: 'not-run', refusal: { kind: 'attempt-not-saved' } };
	}
	let outcome: CommitOutcome;
	try {
		outcome = await props.port.run(parsed.values, attempt.attemptId);
	} catch {
		// The attempt is saved and may have reached the server: settle it, never guess.
		outcome = { kind: 'unconfirmed' };
	}
	return { kind: 'ran', attempt, outcome };
}

/** Check again: asks the port what the saved attempt did, with its own attempt id (R19). */
export async function settleUnconfirmedCardCommit(props: {
	readonly attempt: CardCommitAttempt;
	readonly port: CardCommitPort;
}): Promise<CommitOutcome> {
	try {
		return await props.port.settle(props.attempt.attemptId);
	} catch {
		return { kind: 'unconfirmed' };
	}
}
