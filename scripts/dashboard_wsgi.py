"""WSGI entrypoint for container and production-style dashboard deployments."""
from run_demo_dashboard import create_app

app = create_app()
