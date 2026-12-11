from .permissions import ROLES, role_for_user


class RoleMiddleware:
    """Derive permissions from the authenticated account, never from request headers."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        role = role_for_user(request.user)
        request.role = role if role in ROLES else "viewer"
        return self.get_response(request)
