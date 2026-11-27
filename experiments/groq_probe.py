"""Diagnose Groq API access. Requires requests: python -m pip install requests."""

import argparse
from getpass import getpass
import os
import sys

import requests


BASE_URL = "https://api.groq.com/openai/v1"
HTTP_ERRORS = {
    400: "请求参数或模型不受支持",
    401: "认证失败，请检查 API Key",
    403: "请求被拒绝，可能涉及访问策略、组织或项目权限",
    404: "接口或模型不存在",
    422: "服务无法处理请求内容",
    429: "请求达到速率或额度限制",
}


def safe_text(value, key):
    if not isinstance(value, str):
        return ""
    return " ".join(value.replace(key, "[已隐藏]").split())[:300]


def main():
    parser = argparse.ArgumentParser(description="诊断 Groq API 连接")
    parser.add_argument("--model", help="指定后试跑该模型，可能消耗少量额度。默认仅查询模型列表。")
    args = parser.parse_args()

    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key and sys.stdin.isatty():
        key = getpass("Groq API Key（输入时隐藏）: ").strip()
    if not key:
        print("缺少 GROQ_API_KEY，请设置环境变量或在交互终端运行。", file=sys.stderr)
        return 2

    method, endpoint = ("POST", "/chat/completions") if args.model else ("GET", "/models")
    payload = None
    if args.model:
        payload = {
            "model": args.model,
            "messages": [{"role": "user", "content": "Reply with OK only."}],
            "max_completion_tokens": 128,
        }
    print(f"{method} {BASE_URL}{endpoint}")

    try:
        response = requests.request(
            method, BASE_URL + endpoint, json=payload,
            headers={"Authorization": f"Bearer {key}"},
            timeout=(5, 15), allow_redirects=False,
        )
    except requests.exceptions.ConnectTimeout:
        print("连接超时，未能及时建立连接。")
        return 1
    except requests.exceptions.ReadTimeout:
        print("读取超时，服务端未及时返回数据。")
        return 1
    except requests.exceptions.ProxyError:
        print("代理连接失败。")
        return 1
    except requests.exceptions.SSLError:
        print("TLS 连接失败，请检查证书或代理配置。")
        return 1
    except requests.exceptions.ConnectionError:
        print("网络连接失败，请检查 DNS、网络或防火墙。")
        return 1
    except requests.RequestException as error:
        print(f"请求失败 ({type(error).__name__})。")
        return 1

    status = response.status_code
    print(f"HTTP {status}")
    try:
        body = response.json()
    except ValueError:
        body = None

    if not 200 <= status < 300:
        if 300 <= status < 400:
            print("接口返回了重定向。")
        elif 500 <= status < 600:
            print("服务端或网关出错。")
        else:
            print(HTTP_ERRORS.get(status, "接口拒绝了请求。"))
        error = body.get("error") if isinstance(body, dict) else None
        if isinstance(error, dict):
            for field in ("code", "type", "message"):
                if detail := safe_text(error.get(field), key):
                    print(f"{field} = {detail}")
        elif body is None:
            print("服务端返回了非 JSON 内容。")
        if retry_after := safe_text(response.headers.get("Retry-After"), key):
            print(f"Retry-After = {retry_after}")
        return 1

    field = "choices" if args.model else "data"
    items = body.get(field) if isinstance(body, dict) else None
    if not isinstance(items, list) or (args.model and not items):
        print("HTTP 请求成功，但响应格式与 Groq API 预期不符。")
        return 1
    if args.model:
        print(f"模型请求成功 ({safe_text(args.model, key)})。")
    else:
        print(f"模型列表读取成功，共 {len(items)} 个模型。")
        for item in items:
            if isinstance(item, dict) and (model := safe_text(item.get("id"), key)):
                print(f"  {model}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
