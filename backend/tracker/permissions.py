"""Roles and what they may do. This is the ONE place permission rules live.

The REST views, the CSV import and the chatbot's confirm step all call these
functions, so the chatbot can never do something the user could not do by hand.
"""

ROLES = ["viewer", "recruiter", "admin"]

_GRANTS = {
    "viewer": {"read"},
    "recruiter": {"read", "write", "move_stage", "add_note", "import", "documents", "hire"},
    "admin": {"read", "write", "move_stage", "add_note", "import", "documents", "hire", "delete"},
}

# Offer and Hired transitions require the hire permission.
HIRE_REQUIRED_STAGES = {"Offer", "Hired"}


def role_for_user(user):
    if not user.is_authenticated:
        return "viewer"
    if user.is_superuser:
        return "admin"
    from .models import UserRole

    role = UserRole.objects.filter(user=user).values_list("role", flat=True).first()
    return role if role in ROLES else "viewer"


def can(role, permission):
    return permission in _GRANTS.get(role, set())


def check_stage_move(role, new_stage):
    """Returns (ok, reason)."""
    if not can(role, "move_stage"):
        return False, f'Role "{role}" cannot move candidates.'
    if new_stage in HIRE_REQUIRED_STAGES and not can(role, "hire"):
        return False, f'Moving a candidate to "{new_stage}" requires the hire permission.'
    return True, None


def check_add_note(role):
    if can(role, "add_note"):
        return True, None
    return False, f'Role "{role}" cannot add notes.'
