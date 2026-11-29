# Connect to the verification signaling server and require a pong.
import base64
import json
import os
import socket
import sys

host, port = "127.0.0.1", 18080
sock = socket.create_connection((host, port), 5)
key = base64.b64encode(os.urandom(16)).decode()
sock.sendall(
    (
        f"GET / HTTP/1.1\r\n"
        f"Host: {host}:{port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    ).encode()
)
buf = b""
while b"\r\n\r\n" not in buf:
    chunk = sock.recv(4096)
    if not chunk:
        sys.exit("signaling closed before the handshake")
    buf += chunk
head, rest = buf.split(b"\r\n\r\n", 1)
if b" 101 " not in head.split(b"\r\n", 1)[0]:
    sys.exit("signaling did not accept the websocket")

payload = json.dumps({"type": "ping"}).encode()
mask = os.urandom(4)
masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
sock.sendall(bytes([0x81, 0x80 | len(payload)]) + mask + masked)
sock.settimeout(5)
data = rest
while True:
    if len(data) >= 2:
        length = data[1] & 0x7F
        offset = 2
        if length == 126 and len(data) >= 4:
            length = int.from_bytes(data[2:4], "big")
            offset = 4
        if len(data) >= offset + length:
            message = json.loads(data[offset:offset + length])
            if message.get("type") != "pong":
                sys.exit(f"signaling replied {message.get('type')}")
            break
    chunk = sock.recv(4096)
    if not chunk:
        sys.exit("signaling closed before pong")
    data += chunk
sock.close()
