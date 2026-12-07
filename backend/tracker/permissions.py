"""Roles and what they may do. This is the ONE place permission rules live.

The REST views, the CSV import and the chatbot's confirm step all call these
functions, so the chatbot can never do something the user could not do by hand.

NOTE: the role comes from an X-Role header (see middleware.py). That is demo-level
auth. In production it would come from a verified session or token; the checks
below would stay exactly the same.
"""

ROLES = ["viewer", "recruiter", "admin"]

_GRANTS = {
    "viewer": {"read"},
    "recruiter": {"read", "write", "move_stage", "add_note", "import", "documents"},
    "admin": {"read", "write", "move_stage", "add_note", "import", "documents", "hire", "delete"},
}

# Offers and hires are the sensitive stages: admin only.
ADMIN_ONLY_STAGES = {"Offer", "Hired"}


def can(role, permission):
    return permission in _GRANTS.get(role, set())


def check_stage_move(role, new_stage):
    """Returns (ok, reason)."""
    if not can(role, "move_stage"):
        return False, f'Role "{role}" cannot move candidates.'
    if new_stage in ADMIN_ONLY_STAGES and not can(role, "hire"):
        return False, f'Moving a candidate to "{new_stage}" needs the admin role.'
    return True, None


def check_add_note(role):
    if can(role, "add_note"):
        return True, None
    return False, f'Role "{role}" cannot add notes.'
