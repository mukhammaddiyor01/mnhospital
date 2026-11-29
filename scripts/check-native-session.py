#!/usr/bin/env python3
"""Smoke-test native patient sessions with a test account. Never prints credentials.

Usage: check-native-session.py <base-url> <test-patient-nickname>
"""
import getpass
import json
import sys
import urllib.error
import urllib.request

base, nickname = sys.argv[1].rstrip('/'), sys.argv[2]
password = getpass.getpass('Test account password: ')
failed = False


def post(route, body):
    request = urllib.request.Request(
        f'{base}/mobile/session/{route}', json.dumps(body).encode(), {'Content-Type': 'application/json'}
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, {}


def check(label, route, body, expected):
    global failed
    status, result = post(route, body)
    failed |= status != expected
    print(f"{'OK  ' if status == expected else 'FAIL'} {label}: {status} (expected {expected})")
    if status != expected and expected == 201:
        sys.exit(1)
    return result


def pair(session):
    return {'refreshToken': session['refreshToken'], 'previousAccessToken': session['accessToken']}


login = {'memberNick': nickname, 'memberPassword': password}
check('wrong password', 'login', {**login, 'memberPassword': 'wrong-password'}, 401)
first = check('login', 'login', login, 201)
second = check('refresh', 'refresh', pair(first), 201)
check('replayed old credential', 'refresh', pair(first), 401)
check('session revoked by replay', 'refresh', pair(second), 401)
third = check('login again', 'login', login, 201)
check('logout', 'logout', pair(third), 201)
check('logout repeated', 'logout', pair(third), 201)
check('refresh after logout', 'refresh', pair(third), 401)
sys.exit(1 if failed else 0)
