from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from api.routers import assist, workspace, settings, harnesses, images, git

app = FastAPI(title="SLM Writing Engine API")

app.add_middleware(
    CORSMiddleware,
    # Local backend: only the dev/UI origins (any localhost port covers the
    # Vite dev server and e2e ports) and Tauri webview origins may call the
    # API — a wildcard here would let any visited website drive destructive
    # endpoints (restore, delete, commit) while the backend is running.
    allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|tauri://localhost|https://tauri\.localhost)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(assist.router)
app.include_router(workspace.router)
app.include_router(git.router)
app.include_router(settings.router)
app.include_router(harnesses.router)
app.include_router(images.router)

@app.get("/")
def root():
    return {"message": "SLM Writing Engine API is running"}
