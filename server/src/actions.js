// Safe actions. The chatbot can only PROPOSE a change; nothing is written until a
// human confirms it. Permissions are checked twice, and both times on the server:
//   1. at proposal time  (don't even offer something the user may not do)
//   2. at confirm time   (the confirming user's role is what counts, not the proposer's)
import { STAGES } from './store.js';
import { checkStageMove, checkAddNote } from './permissions.js';

function permissionFor(role, type, payload) {
  if (type === 'move_stage') return checkStageMove(role, payload.newStage);
  if (type === 'add_note') return checkAddNote(role);
  return { ok: false, reason: `Unknown action type "${type}".` };
}

export function proposeAction(store, role, { type, candidateId, payload }) {
  const cand = store.getCandidate(candidateId);
  if (!cand) return { error: `No candidate with id ${candidateId}.` };

  if (type === 'move_stage') {
    if (!STAGES.includes(payload.newStage)) return { error: `"${payload.newStage}" is not a stage. Use one of: ${STAGES.join(', ')}.` };
    if (cand.stage === payload.newStage) return { error: `${cand.name} is already in ${cand.stage}.` };
  }
  if (type === 'add_note' && !String(payload.text || '').trim()) return { error: 'Note text is empty.' };

  const perm = permissionFor(role, type, payload);
  if (!perm.ok) return { error: perm.reason };

  const summary =
    type === 'move_stage'
      ? `Move ${cand.name} from ${cand.stage} to ${payload.newStage}`
      : `Add note to ${cand.name}: "${String(payload.text).trim()}"`;

  const action = store.addPending({ type, candidateId, payload, summary, proposedBy: role });
  return { action };
}

export function confirmAction(store, actionId, role, who = role) {
  const action = store.getPending(actionId);
  if (!action) return { status: 404, error: 'Action not found.' };
  if (action.status !== 'pending') return { status: 409, error: `Action already ${action.status}.` };

  const cand = store.getCandidate(action.candidateId);
  if (!cand) return { status: 404, error: 'Candidate no longer exists.' };

  const perm = permissionFor(role, action.type, action.payload);
  if (!perm.ok) return { status: 403, error: perm.reason };

  let before;
  if (action.type === 'move_stage') {
    before = cand.stage;
    store.updateCandidate(cand.id, { stage: action.payload.newStage });
  } else if (action.type === 'add_note') {
    store.updateCandidate(cand.id, { notes: [...cand.notes, String(action.payload.text).trim()] });
  }
  store.setPendingStatus(action.id, 'confirmed');
  store.audit({ actionId: action.id, type: action.type, candidateId: cand.id, by: who, before, payload: action.payload, via: 'chatbot' });
  return { status: 200, action: store.getPending(action.id), candidate: store.getCandidate(cand.id) };
}

export function rejectAction(store, actionId) {
  const action = store.getPending(actionId);
  if (!action) return { status: 404, error: 'Action not found.' };
  if (action.status !== 'pending') return { status: 409, error: `Action already ${action.status}.` };
  return { status: 200, action: store.setPendingStatus(actionId, 'rejected') };
}
