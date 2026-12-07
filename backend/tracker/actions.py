"""Safe actions. The chatbot can only PROPOSE a change; nothing is written until a human
confirms it. Permissions are checked twice, both times on the server:
  1. at proposal time  (don't even offer something the user may not do)
  2. at confirm time   (the confirming user's role is what counts, not the proposer's)
"""
from django.db import transaction
from django.utils import timezone

from .models import STAGES, AuditLog, Candidate, PendingAction
from .permissions import check_add_note, check_stage_move


def _permission_for(role, type_, payload):
    if type_ == "move_stage":
        return check_stage_move(role, payload.get("newStage"))
    if type_ == "add_note":
        return check_add_note(role)
    return False, f'Unknown action type "{type_}".'


def propose_action(role, type_, candidate_id, payload):
    """Returns (action, error). Creates a PENDING record only; the candidate is untouched."""
    try:
        cand = Candidate.objects.get(pk=candidate_id)
    except Candidate.DoesNotExist:
        return None, f"No candidate with id {candidate_id}."

    if type_ == "move_stage":
        new_stage = payload.get("newStage")
        if new_stage not in STAGES:
            return None, f'"{new_stage}" is not a stage. Use one of: {", ".join(STAGES)}.'
        if cand.stage == new_stage:
            return None, f"{cand.name} is already in {cand.stage}."
    if type_ == "add_note" and not str(payload.get("text", "")).strip():
        return None, "Note text is empty."

    ok, reason = _permission_for(role, type_, payload)
    if not ok:
        return None, reason

    if type_ == "move_stage":
        summary = f"Move {cand.name} from {cand.stage} to {payload['newStage']}"
    else:
        summary = f'Add note to {cand.name}: "{str(payload["text"]).strip()}"'
    action = PendingAction.objects.create(type=type_, candidate=cand, payload=payload,
                                          summary=summary, proposed_by=role)
    return action, None


def confirm_action(action_id, role):
    """Returns (http_status, body). Applies the change exactly once."""
    with transaction.atomic():
        try:
            action = PendingAction.objects.select_for_update().select_related("candidate").get(pk=action_id)
        except PendingAction.DoesNotExist:
            return 404, {"error": "Action not found."}
        if action.status != "pending":
            return 409, {"error": f"Action already {action.status}."}

        ok, reason = _permission_for(role, action.type, action.payload)
        if not ok:
            return 403, {"error": reason}

        cand = action.candidate
        before = None
        if action.type == "move_stage":
            before = cand.stage
            cand.stage = action.payload["newStage"]
        elif action.type == "add_note":
            cand.notes = [*cand.notes, str(action.payload["text"]).strip()]
        cand.save()

        action.status = "confirmed"
        action.resolved_at = timezone.now()
        action.save()
        AuditLog.objects.create(action=action, type=action.type, candidate_id=cand.id, by_role=role,
                                before=before, payload=action.payload, via="chatbot")
        return 200, {"action": action.to_dict(), "candidate": cand.to_dict()}


def reject_action(action_id):
    try:
        action = PendingAction.objects.get(pk=action_id)
    except PendingAction.DoesNotExist:
        return 404, {"error": "Action not found."}
    if action.status != "pending":
        return 409, {"error": f"Action already {action.status}."}
    action.status = "rejected"
    action.resolved_at = timezone.now()
    action.save()
    return 200, {"action": action.to_dict()}
