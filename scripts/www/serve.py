# -*- coding: utf-8 -*-
"""CineBook 本地预览服务器（多线程版）。

旧版 start-preview.ps1 是单线程 + 无超时，手机浏览器并发连接会把服务卡死，
表现为「手机打开很慢」或 net::ERR_CONNECTION_ABORTED。本文件改用线程服务器，
每个连接独立线程，空闲连接不会阻塞其它请求。
"""

import os
import socket
import socketserver
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
BASE_PORT = 4174
PORT_RANGE = 10


class CineBookHandler(SimpleHTTPRequestHandler):
    server_version = "CineBookPreview/2"
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # 手机端大量中断连接属正常现象，不刷错误
        pass


class Handler(CineBookHandler):
    timeout = 20


def lan_addresses():
    found = []
    try:
        host = socket.gethostname()
        for info in socket.getaddrinfo(host, None, socket.AF_INET):
            ip = info[4][0]
            if (
                ip
                and not ip.startswith("127.")
                and not ip.startswith("169.254.")
                and ip not in found
            ):
                found.append(ip)
    except OSError:
        pass
    if not found:
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            probe.settimeout(0.2)
            probe.connect(("223.5.5.5", 80))
            found.append(probe.getsockname()[0])
            probe.close()
        except OSError:
            pass
    return found


def main():
    httpd = None
    port = None
    for offset in range(PORT_RANGE):
        candidate = BASE_PORT + offset
        try:
            httpd = Server(("0.0.0.0", candidate), Handler)
            port = candidate
            break
        except OSError:
            httpd = None
    if httpd is None:
        print("端口 %d-%d 全部被占用，请关闭一些预览窗口后重试。" % (BASE_PORT, BASE_PORT + PORT_RANGE - 1))
        try:
            input("按回车退出")
        except EOFError:
            pass
        return 1

    loopback = "http://127.0.0.1:%d/" % port
    print("CineBook 预览服务器已启动（多线程，端口 %d）" % port)
    print("电脑访问：%s" % loopback)
    addrs = lan_addresses()
    if addrs:
        for ip in addrs:
            print("手机访问：http://%s:%d/" % (ip, port))
    else:
        print("手机访问：请在电脑运行 ipconfig 查看无线局域网 IPv4 地址。")
    print("手机与电脑需连接同一个 WiFi；首次运行请允许 Windows 防火墙“专用网络”访问。")
    print("关闭此窗口或按 Ctrl+C 停止服务器。")
    sys.stdout.flush()

    try:
        webbrowser.open(loopback)
    except Exception:
        pass

    try:
        httpd.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        print("\n服务器已停止。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
