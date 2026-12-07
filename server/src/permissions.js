// Roles and what they may do. This is the ONE place permission rules live.
// Both the REST API and the chatbot's confirm step call can()/checkStageMove(),
// so the chatbot can never do something the user could not do by hand.
//
// NOTE: the role comes from an X-Role header, which is demo-level auth.
// In production it would come from a verified session or token; the checks
// below would stay exactly the same.

export const ROLES = ['viewer', 'recruiter', 'admin'];

const GRANTS = {
  viewer: new Set(['read']),
  recruiter: new Set(['read', 'write', 'move_stage', 'add_note', 'import', 'documents']),
  admin: new Set(['read', 'write', 'move_stage', 'add_note', 'import', 'documents', 'hire', 'delete']),
};

export function can(role, permission) {
  return Boolean(GRANTS[role] && GRANTS[role].has(permission));
}

// Offers and hires are the sensitive stages: admin only.
const ADMIN_ONLY_STAGES = new Set(['Offer', 'Hired']);

export function checkStageMove(role, newStage) {
  if (!can(role, 'move_stage')) return { ok: false, reason: `Role "${role}" cannot move candidates.` };
  if (ADMIN_ONLY_STAGES.has(newStage) && !can(role, 'hire')) {
    return { ok: false, reason: `Moving a candidate to "${newStage}" needs the admin role.` };
  }
  return { ok: true };
}

export function checkAddNote(role) {
  return can(role, 'add_note')
    ? { ok: true }
    : { ok: false, reason: `Role "${role}" cannot add notes.` };
}
