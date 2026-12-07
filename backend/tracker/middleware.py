from .permissions import ROLES


class RoleMiddleware:
    """Demo auth: read the role from the X-Role header. Unknown or missing -> least privilege."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        role = (request.headers.get("X-Role") or "viewer").lower()
        request.role = role if role in ROLES else "viewer"
        return self.get_response(request)
