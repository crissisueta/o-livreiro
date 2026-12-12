import base64
import json
import os
import secrets
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path

import requests
from flask import Flask, jsonify, redirect, render_template, request, session
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / "admin" / "private"
PUBLIC_DATA = ROOT / "data"
PRIVATE.mkdir(parents=True, exist_ok=True)

load_dotenv(ROOT / ".env")

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY", secrets.token_hex(32))


def read_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def now():
    return datetime.now(timezone.utc).isoformat()


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("authenticated"):
            return redirect("/login")
        return view(*args, **kwargs)
    return wrapped


class GitHubClient:
    def __init__(self):
        self.owner = os.getenv("GITHUB_OWNER", "")
        self.repo = os.getenv("GITHUB_REPO", "")
        self.branch = os.getenv("GITHUB_BRANCH", "main")
        self.token = os.getenv("GITHUB_TOKEN", "")

    @property
    def configured(self):
        return bool(self.owner and self.repo and self.token)

    @property
    def headers(self):
        return {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

    def get_file(self, path):
        if not self.configured:
            raise RuntimeError("GitHub não configurado")
        response = requests.get(
            f"https://api.github.com/repos/{self.owner}/{self.repo}/contents/{path}",
            params={"ref": self.branch},
            headers=self.headers,
            timeout=20,
        )
        response.raise_for_status()
        payload = response.json()
        content = base64.b64decode(payload["content"]).decode("utf-8")
        return json.loads(content), payload["sha"]

    def put_file(self, path, value, sha, message):
        if not self.configured:
            raise RuntimeError("GitHub não configurado")
        encoded = base64.b64encode(
            (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        ).decode("ascii")
        body = {"message": message, "content": encoded, "branch": self.branch, "sha": sha}
        response = requests.put(
            f"https://api.github.com/repos/{self.owner}/{self.repo}/contents/{path}",
            headers=self.headers,
            json=body,
            timeout=20,
        )
        response.raise_for_status()
        return response.json()

    def issues(self, labels=""):
        if not self.configured:
            return []
        params = {"state": "open", "per_page": 100}
        if labels:
            params["labels"] = labels
        response = requests.get(
            f"https://api.github.com/repos/{self.owner}/{self.repo}/issues",
            headers=self.headers,
            params=params,
            timeout=20,
        )
        response.raise_for_status()
        return [issue for issue in response.json() if "pull_request" not in issue]


github = GitHubClient()


def load_state():
    state = read_json(PRIVATE / "state.json", {
        "books": read_json(PUBLIC_DATA / "books.json", []),
        "reservations": [],
        "wishes": [],
        "baseline_books_sha": None,
        "last_sync": None,
        "dirty": False,
        "conflict": None,
    })
    state.setdefault("books", read_json(PUBLIC_DATA / "books.json", []))
    state.setdefault("reservations", [])
    state.setdefault("wishes", [])
    state.setdefault("dirty", False)
    return state


def save_state(state):
    write_json(PRIVATE / "state.json", state)


def merge_by_id(local, remote):
    result = {item["id"]: item for item in remote if "id" in item}
    result.update({item["id"]: item for item in local if "id" in item})
    return list(result.values())


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        password = os.getenv("ADMIN_PASSWORD", "troque-esta-senha")
        if secrets.compare_digest(request.form.get("password", ""), password):
            session["authenticated"] = True
            return redirect("/")
        return render_template("login.html", error="Senha incorreta.")
    return render_template("login.html")


@app.route("/logout")
def logout():
    session.clear()
    return redirect("/login")


@app.route("/")
@login_required
def index():
    state = load_state()
    github_status = "Configurado" if github.configured else "Não configurado"
    return render_template("index.html", state=state, github_status=github_status)


@app.route("/api/dashboard")
@login_required
def dashboard():
    state = load_state()
    return jsonify({
        "total": len(state["books"]),
        "available": sum(bool(book["available"]) for book in state["books"]),
        "reserved": sum(not bool(book["available"]) for book in state["books"]),
        "pending_reservations": sum(r["status"] == "pending" for r in state["reservations"]),
        "pending_wishes": sum(r["status"] == "pending" for r in state["wishes"]),
        "last_sync": state.get("last_sync"),
        "conflict": state.get("conflict"),
        "github_configured": github.configured,
    })


@app.route("/api/books", methods=["GET", "POST"])
@login_required
def books():
    state = load_state()
    if request.method == "GET":
        return jsonify(state["books"])
    data = request.get_json(silent=True) or request.form.to_dict()
    book_id = data.get("id", "").strip() or f"LV-{secrets.token_hex(3).upper()}"
    normalized = {
        "id": book_id,
        "title": data.get("title", "").strip(),
        "author": data.get("author", "").strip(),
        "publisher": data.get("publisher", "").strip(),
        "year": int(data["year"]) if str(data.get("year", "")).isdigit() else None,
        "genre": data.get("genre", "").strip(),
        "description": data.get("description", "").strip(),
        "condition": data.get("condition", "Bom"),
        "price": float(data.get("price", 0)),
        "cover": data.get("cover", ""),
        "available": str(data.get("available", "true")).lower() in ("true", "1", "on"),
        "featured": str(data.get("featured", "false")).lower() in ("true", "1", "on"),
        "added_at": data.get("added_at") or datetime.now().date().isoformat(),
    }
    if not normalized["title"] or not normalized["author"]:
        return jsonify({"error": "Título e autor são obrigatórios"}), 400
    existing = next((i for i, item in enumerate(state["books"]) if item["id"] == book_id), None)
    if existing is None:
        state["books"].append(normalized)
    else:
        state["books"][existing] = normalized
    state["dirty"] = True
    save_state(state)
    return jsonify(normalized), 201 if existing is None else 200


@app.route("/api/books/<book_id>", methods=["PUT", "DELETE"])
@login_required
def book_detail(book_id):
    state = load_state()
    if request.method == "DELETE":
        state["books"] = [book for book in state["books"] if book["id"] != book_id]
        state["dirty"] = True
        save_state(state)
        return jsonify({"ok": True})
    data = request.get_json(silent=True) or {}
    for book in state["books"]:
        if book["id"] == book_id:
            book.update(data)
            if "price" in data:
                book["price"] = float(data["price"])
            if "available" in data:
                book["available"] = bool(data["available"])
            state["dirty"] = True
            save_state(state)
            return jsonify(book)
    return jsonify({"error": "Livro não encontrado"}), 404


@app.route("/api/books/<book_id>/cover", methods=["POST"])
@login_required
def upload_cover(book_id):
    uploaded = request.files.get("cover")
    if not uploaded or uploaded.filename == "":
        return jsonify({"error": "Nenhuma imagem enviada"}), 400
    if uploaded.mimetype not in ("image/jpeg", "image/png", "image/webp"):
        return jsonify({"error": "Use JPG, PNG ou WebP"}), 400
    covers = ROOT / "docs" / "images" / "covers"
    covers.mkdir(parents=True, exist_ok=True)
    extension = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[uploaded.mimetype]
    filename = f"{book_id.lower()}{extension}"
    uploaded.save(covers / filename)
    state = load_state()
    for book in state["books"]:
        if book["id"] == book_id:
            book["cover"] = f"images/covers/{filename}"
    state["dirty"] = True
    save_state(state)
    return jsonify({"cover": f"images/covers/{filename}"})


@app.route("/api/reservations")
@login_required
def reservations():
    state = load_state()
    return jsonify(state["reservations"])


@app.route("/api/wishes")
@login_required
def wishes():
    state = load_state()
    return jsonify(state["wishes"])


@app.route("/api/requests/<kind>/<request_id>", methods=["PATCH"])
@login_required
def update_request(kind, request_id):
    if kind not in ("reservations", "wishes"):
        return jsonify({"error": "Tipo inválido"}), 400
    state = load_state()
    data = request.get_json(silent=True) or {}
    status = data.get("status")
    allowed = {
        "reservations": ("pending", "approved", "rejected", "completed"),
        "wishes": ("pending", "fulfilled", "unavailable"),
    }
    if status not in allowed[kind]:
        return jsonify({"error": "Status inválido"}), 400
    for item in state[kind]:
        if item["request_id"] == request_id:
            item["status"] = status
            item["updated_at"] = now()
            save_state(state)
            return jsonify(item)
    return jsonify({"error": "Pedido não encontrado"}), 404


@app.route("/api/sync", methods=["POST"])
@login_required
def sync():
    state = load_state()
    if not github.configured:
        return jsonify({"error": "Configure GITHUB_OWNER, GITHUB_REPO e GITHUB_TOKEN"}), 400
    try:
        remote, remote_sha = github.get_file("data/books.json")
        if state.get("conflict"):
            return jsonify({"error": "Resolva o conflito antes de sincronizar", "conflict": state["conflict"]}), 409
        if state["dirty"] and state.get("baseline_books_sha") and remote_sha != state["baseline_books_sha"]:
            state["conflict"] = {
                "detected_at": now(),
                "local_changed": True,
                "remote_sha": remote_sha,
                "baseline_sha": state["baseline_books_sha"],
            }
            save_state(state)
            return jsonify({"error": "Mudanças remotas conflitantes detectadas", "conflict": state["conflict"]}), 409
        if state["dirty"]:
            result = github.put_file("data/books.json", state["books"], remote_sha, "Atualizar catálogo — O Livreiro")
            remote_sha = result["content"]["sha"]
            state["books"] = read_json(PUBLIC_DATA / "books.json", state["books"])
            write_json(PUBLIC_DATA / "books.json", state["books"])
            write_json(ROOT / "docs" / "data" / "books.json", state["books"])
            state["dirty"] = False
        else:
            state["books"] = merge_by_id(state["books"], remote)
            write_json(PUBLIC_DATA / "books.json", state["books"])
            write_json(ROOT / "docs" / "data" / "books.json", state["books"])

        incoming = github.issues()
        for issue in incoming:
            labels = {label["name"] for label in issue.get("labels", [])}
            kind = "reservations" if "reservation" in labels else "wishes"
            request_id = secrets.token_hex(8)
            body = issue.get("body") or ""
            if "ID:" in body:
                line = next((line for line in body.splitlines() if line.strip().startswith("- ID:")), "")
                request_id = line.split(":", 1)[-1].strip()
            item = {
                "request_id": request_id,
                "name": "Via GitHub",
                "contact": "",
                "title": issue["title"],
                "comments": body,
                "created_at": issue["created_at"],
                "status": "pending",
                "issue_number": issue["number"],
                "issue_url": issue["html_url"],
            }
            collection = state[kind]
            if not any(row["request_id"] == request_id for row in collection):
                collection.append(item)

        state["baseline_books_sha"] = remote_sha
        state["last_sync"] = now()
        save_state(state)
        write_json(PUBLIC_DATA / "reservations.json", state["reservations"])
        write_json(PUBLIC_DATA / "wishes.json", state["wishes"])
        return jsonify({"ok": True, "last_sync": state["last_sync"]})
    except requests.RequestException as error:
        return jsonify({"error": f"Falha de rede: {error}"}), 502
    except Exception as error:
        return jsonify({"error": str(error)}), 500


@app.route("/api/sync/resolve", methods=["POST"])
@login_required
def resolve_conflict():
    state = load_state()
    choice = (request.get_json(silent=True) or {}).get("choice")
    if choice == "remote":
        try:
            remote, sha = github.get_file("data/books.json")
            state["books"] = remote
            state["baseline_books_sha"] = sha
            write_json(PUBLIC_DATA / "books.json", remote)
            write_json(ROOT / "docs" / "data" / "books.json", remote)
            state["dirty"] = False
        except requests.RequestException as error:
            return jsonify({"error": str(error)}), 502
    elif choice == "local":
        state["conflict"]["baseline_sha"] = state["conflict"]["remote_sha"]
    else:
        return jsonify({"error": "Escolha remote ou local"}), 400
    state["conflict"] = None
    state["last_sync"] = now()
    save_state(state)
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
