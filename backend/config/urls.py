from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path
from django.views.static import serve

from tracker import views

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("tracker.urls")),
]

# Serve the built React app from the same process, if it has been built.
if (settings.CLIENT_DIST / "index.html").exists():
    urlpatterns += [
        re_path(r"^assets/(?P<path>.*)$", serve, {"document_root": settings.CLIENT_DIST / "assets"}),
        re_path(r"^(?!api/|admin/)(?P<path>.*)$", views.spa),
    ]
