import hmac
import os
import secrets
from functools import wraps
from urllib.parse import urljoin

import requests
from dotenv import load_dotenv
from flask import Flask, abort, jsonify, redirect, render_template, request, session

load_dotenv()

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Strict",
    SESSION_COOKIE_SECURE=False,
    MAX_CONTENT_LENGTH=8 * 1024 * 1024,
)


def configuration_error():
    required = ("ADMIN_PASSWORD", "CLOUDFLARE_ADMIN_TOKEN", "CLOUDFLARE_API_URL")
    missing = [key for key in required if not os.getenv(key)]
    return missing


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("authenticated"):
            if request.path.startswith("/admin-api/"):
                return jsonify({"error": "Sessão encerrada. Entre novamente."}), 401
            return redirect("/login")
        return view(*args, **kwargs)
    return wrapped


def csrf_required():
    supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token")
    expected = session.get("csrf_token", "")
    return bool(expected and supplied and hmac.compare_digest(supplied, expected))


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        session_csrf = session.get("login_csrf")
        if not session_csrf or not hmac.compare_digest(
            request.form.get("csrf_token", ""), session_csrf
        ):
            abort(400, "Formulário inválido. Atualize a página e tente novamente.")
        password = os.getenv("ADMIN_PASSWORD", "")
        if password and hmac.compare_digest(request.form.get("password", ""), password):
            session.clear()
            session["authenticated"] = True
            session["csrf_token"] = secrets.token_urlsafe(32)
            return redirect("/")
        message = "Configure as credenciais no arquivo .env." if configuration_error() else "Senha incorreta."
        session["login_csrf"] = secrets.token_urlsafe(32)
        return render_template("login.html", error=message, csrf_token=session["login_csrf"])
    session["login_csrf"] = secrets.token_urlsafe(32)
    return render_template(
        "login.html",
        error="Configure o arquivo .env antes de entrar." if configuration_error() else None,
        csrf_token=session["login_csrf"],
    )


@app.route("/logout", methods=["POST"])
@login_required
def logout():
    if not csrf_required():
        abort(400, "Token de segurança inválido.")
    session.clear()
    return redirect("/login")


@app.route("/")
@login_required
def index():
    return render_template(
        "index.html",
        csrf_token=session["csrf_token"],
        api_configured=not configuration_error(),
    )


@app.route("/admin-api/<path:path>", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
@login_required
def admin_api(path):
    if request.method not in ("GET", "HEAD") and not csrf_required():
        return jsonify({"error": "Token de segurança inválido. Atualize a página."}), 400
    missing = configuration_error()
    if missing:
        return jsonify({"error": f"Configure no .env: {', '.join(missing)}"}), 503

    base_url = os.environ["CLOUDFLARE_API_URL"].rstrip("/") + "/"
    url = urljoin(base_url, f"api/admin/{path}")
    headers = {"Authorization": f"Bearer {os.environ['CLOUDFLARE_ADMIN_TOKEN']}"}
    if request.content_type and request.content_type.startswith("application/json"):
        headers["Content-Type"] = "application/json"
        body = request.get_data()
        files = None
        data = None
    elif request.files:
        body = None
        data = request.form.to_dict()
        files = {
            key: (upload.filename, upload.stream, upload.content_type)
            for key, upload in request.files.items()
        }
    else:
        body = request.get_data() or None
        data = None
        files = None
    try:
        response = requests.request(
            request.method,
            url,
            params=request.args,
            headers=headers,
            data=data if files else body,
            files=files,
            timeout=20,
        )
    except requests.RequestException:
        return jsonify({"error": "Não foi possível conectar à API Cloudflare."}), 502

    content_type = response.headers.get("Content-Type", "application/json")
    return response.content, response.status_code, {"Content-Type": content_type}


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
