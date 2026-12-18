#!/usr/bin/env python3
"""Customer-local, read-only Hunter MCP inspection. Python 3.10+."""
from datetime import datetime, timezone
import hashlib
import http.client
import json
import os
import re
import sys
import time


# Hunter's official MCP catalog marks these four reads as free. Never forward
# arguments, tool names, endpoints, or headers from the request or a tool result.
ACCOUNT = 'Get-Account-Details'
SEQUENCE = 'Get-Sequence'
MAILBOX = 'Get-Email-Account'
RECIPIENTS = 'List-Sequence-Recipients'
ID_FIELDS = {
    ACCOUNT: (),
    SEQUENCE: ('id', 'sequence_id', 'campaign_id'),
    MAILBOX: ('id', 'email_account_id'),
    RECIPIENTS: ('sequence_id', 'campaign_id', 'id'),
}
VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26')
LIMIT = 20
MAX_PAGES = 10
MAX_BYTES = 1024 * 1024


class Stop(Exception):
    """Only static diagnostic codes may reach the caller."""


def require(condition, code='unsupported_response'):
    if not condition:
        raise Stop(code)


def parse(raw):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), 'ambiguous_json')
        return value
    return json.loads(raw, object_pairs_hook=unique)


def valid_request(row, now):
    require(isinstance(row, dict) and all(type(v) is str for v in row.values()), 'invalid_request')
    fields = {'workspaceId', 'projectId', 'watchId', 'contactId'}
    require(set(row) == fields | {'requestId', 'packetId', 'route', 'namespace', 'effect', 'accountRef',
                                  'mailbox', 'campaign', 'senderSha256', 'recipientSha256', 'expiresAt'},
            'invalid_request')
    require(all(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}', row[key]) for key in fields)
            and row['route'] == row['namespace'] == 'hunter' and row['effect'] in ('draft', 'paused')
            and re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', row['requestId'])
            and re.fullmatch(r'alo_[0-9a-f]{64}', row['packetId'])
            and re.fullmatch(r'[1-9][0-9]{0,18}\.[a-f0-9]{64}', row['accountRef'])
            and all(re.fullmatch(r'[1-9][0-9]{0,18}', row[key]) for key in ('mailbox', 'campaign'))
            and all(re.fullmatch(r'[a-f0-9]{64}', row[key]) for key in ('senderSha256', 'recipientSha256'))
            and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', row['expiresAt']), 'invalid_request')
    expires = datetime.fromisoformat(row['expiresAt'][:-1] + '+00:00').timestamp()
    require(0 < expires - now <= 600, 'stale_request')
    return expires


def read_result(response, expected_id, deadline):
    mime = response.getheader('Content-Type', '').split(';')[0].strip().lower()
    if mime == 'application/json':
        raw = response.read(MAX_BYTES + 1)
        require(len(raw) <= MAX_BYTES, 'oversized_response')
        return parse(raw)
    require(mime == 'text/event-stream')
    # Stop at our matching event. The server may leave the stream open.
    left, parts = MAX_BYTES, []
    while left > 0:
        if time.monotonic() >= deadline:
            raise TimeoutError()
        line = response.readline(left + 1)
        require(line, 'incomplete_stream')
        left -= len(line)
        require(left >= 0, 'oversized_response')
        if line.startswith(b'data:'):
            parts.append(line[5:].strip())
        elif not line.strip() and parts:
            message = parse(b'\n'.join(parts))
            parts = []
            if 'id' in message:
                require(message['id'] == expected_id, 'wrong_response')
                return message
    raise Stop('oversized_response')


class HunterMCP:
    def __init__(self, api_key):
        self.key = api_key
        self.session = None

    def __call__(self, payload, version, timeout):
        method = payload['method']
        require(method in ('initialize', 'notifications/initialized', 'tools/list')
                or (method == 'tools/call' and payload['params']['name'] in ID_FIELDS), 'unsupported_method')
        require(self.key and re.fullmatch(r'[!-~]+', self.key), 'missing_access')
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream',
                   'X-API-Key': self.key}
        if version:
            headers['MCP-Protocol-Version'] = version
        if self.session:
            headers['MCP-Session-Id'] = self.session
        # HTTPSConnection has no redirect handling or proxy/environment routing.
        deadline = time.monotonic() + timeout
        connection = http.client.HTTPSConnection('mcp.hunter.io', timeout=min(timeout, 8))
        try:
            connection.request('POST', '/mcp', json.dumps(payload), headers)
            response = connection.getresponse()
            require(response.status != 401, 'disconnected')
            require(response.status != 403, 'access_denied')
            require(response.status != 429, 'rate_limited')
            require(response.status == (200 if 'id' in payload else 202), 'transport_error')
            session = response.getheader('MCP-Session-Id')
            if session is not None:
                require(re.fullmatch(r'[!-~]{1,512}', session)
                        and (session == self.session or payload['method'] == 'initialize'), 'session_changed')
                self.session = session
            if 'id' in payload:
                return read_result(response, payload['id'], deadline)
        finally:
            connection.close()


def tool_arguments(name, tool, identifier=None, offset=0):
    schema = tool['inputSchema']
    props = schema.get('properties', {})
    require(schema.get('type') == 'object' and isinstance(props, dict), 'unsupported_schema')
    values = {}
    if name != ACCOUNT:
        keys = set(ID_FIELDS[name]).intersection(props)
        require(len(keys) == 1, 'unsupported_schema')
        values[keys.pop()] = identifier
    if name == RECIPIENTS:
        values.update(limit=LIMIT, offset=offset)
    required = schema.get('required', [])
    require(isinstance(required, list) and set(required) <= values.keys()
            and not set(schema).intersection({'$ref', 'anyOf', 'allOf', 'oneOf', 'if'}), 'unsupported_schema')
    for key, value in values.items():
        spec = props.get(key, {})
        kind = spec.get('type')
        require(kind in ('integer', 'number', 'string') and not set(spec).intersection(
            {'$ref', 'anyOf', 'oneOf', 'allOf', 'enum', 'const', 'pattern'}), 'unsupported_schema')
        if kind == 'string':
            values[key] = str(value)
        else:
            require(spec.get('minimum', 0) <= value <= spec.get('maximum', 10**19), 'unsupported_schema')
    return values


def reader(post, request, clock, expires):
    version = None
    index = 0
    deadline = min(clock() + 35, expires)

    def rpc(method, params):
        nonlocal index
        index += 1
        left = deadline - clock()
        require(left > 0, 'timeout')
        packet = {'jsonrpc': '2.0', 'method': method, 'params': params}
        if method == 'notifications/initialized':
            post(packet, version, left)
            return
        reply = post(dict(packet, id=index), version, left)
        require(clock() < deadline, 'timeout')
        require(reply.get('jsonrpc') == '2.0' and type(reply.get('id')) is int and reply['id'] == index
                and 'error' not in reply and isinstance(reply.get('result'), dict), 'rpc_error')
        return reply['result']

    init = rpc('initialize', {'protocolVersion': VERSIONS[0], 'capabilities': {},
                              'clientInfo': {'name': 'agentlinkops-hunter-readback', 'version': '1.0'}})
    version = init['protocolVersion']
    require(version in VERSIONS and isinstance(init['capabilities'].get('tools'), dict), 'unsupported_server')
    rpc('notifications/initialized', {})
    tools, cursors, params = {}, set(), {}
    ids = {ACCOUNT: None, SEQUENCE: int(request['campaign']), MAILBOX: int(request['mailbox']),
           RECIPIENTS: int(request['campaign'])}
    for _ in range(MAX_PAGES):
        page = rpc('tools/list', params)
        require(isinstance(page['tools'], list), 'bad_catalog')
        for item in page['tools']:
            name = item['name']
            if name not in ID_FIELDS:
                continue
            hints = item.get('annotations', {})
            require(name not in tools and hints.get('readOnlyHint', True) is True
                    and hints.get('destructiveHint', False) is False, 'unsafe_catalog')
            tool_arguments(name, item, ids[name])
            tools[name] = item
        if 'nextCursor' not in page:
            break
        cursor = page['nextCursor']
        require(isinstance(cursor, str) and 0 < len(cursor) <= 2048 and cursor not in cursors, 'catalog_cursor')
        cursors.add(cursor)
        params = {'cursor': cursor}
    else:
        raise Stop('catalog_limit')
    require(tools.keys() == ID_FIELDS.keys(), 'missing_read_tool')

    def read(name, offset=0):
        args = tool_arguments(name, tools[name], ids[name], offset)
        result = rpc('tools/call', {'name': name, 'arguments': args})
        require(result.get('isError', False) is False, 'tool_error')
        if 'structuredContent' in result:
            data = result['structuredContent']
        else:
            block, = result['content']
            require(block['type'] == 'text')
            data = parse(block['text'])
        require(isinstance(data, dict) and 'error' not in data and not data.get('errors'))
        return data.get('data', data), data.get('meta', {})

    return read


def address_hash(address):
    require(isinstance(address, str) and re.fullmatch(r'[^\s@]+@[^\s@]+', address))
    return hashlib.sha256(address.lower().encode('utf-8')).hexdigest()


def observe(request, read):
    account, _ = read(ACCOUNT)
    team = account['team_id']
    require(type(team) is int and team > 0 and
            str(team) + '.' + address_hash(account['email']) == request['accountRef'], 'account_mismatch')
    require('data platform' not in account.get('plan_name', '').lower(), 'sequences_unavailable')

    def sequence():
        data, _ = read(SEQUENCE)
        require(type(data['id']) is int and data['id'] == int(request['campaign']), 'sequence_mismatch')
        ids = data['email_account_ids']
        require(isinstance(ids, list) and all(type(v) is int and v > 0 for v in ids)
                and int(request['mailbox']) in ids and len(ids) == len(set(ids)), 'mailbox_mismatch')
        status = data['status']
        require(status in ('draft', 'planned', 'active', 'paused', 'completed', 'archived', 'preparing', 'error'))
        require(data['paused'] is (status == 'paused') and data['archived'] is (status == 'archived')
                and (status != 'draft' or data['started'] is False), 'contradictory_flags')
        count = data['recipients_count']
        require(type(count) is int and 0 <= count <= MAX_PAGES * LIMIT, 'recipient_limit')
        return status, count, sorted(ids)

    snapshot = sequence()
    status, count, ids = snapshot
    mailbox, _ = read(MAILBOX)
    require(type(mailbox['id']) is int and mailbox['id'] == int(request['mailbox']) and
            address_hash(mailbox['email']) == request['senderSha256'], 'sender_mismatch')
    require(mailbox['sending_status'] == 'active', 'inactive_mailbox')
    matches, seen = [], set()
    for offset in range(0, count, LIMIT):
        data, meta = read(RECIPIENTS, offset)
        rows = data['recipients']
        require(isinstance(rows, list) and type(meta['offset']) is int and meta['offset'] == offset
                and type(meta['limit']) is int and meta['limit'] == LIMIT
                and type(meta.get('total', count)) is int and meta.get('total', count) == count
                and len(rows) == min(count - offset, LIMIT), 'incomplete_recipients')
        for scope in (data, meta, meta.get('params', {})):
            for field in ('sequence_id', 'campaign_id'):
                if field in scope:
                    require(str(scope[field]) == request['campaign'], 'sequence_mismatch')
        for row in rows:
            for field in ('sequence_id', 'campaign_id'):
                if field in row:
                    require(str(row[field]) == request['campaign'], 'sequence_mismatch')
            digest = address_hash(row['email'])
            require(digest not in seen, 'duplicate_recipient')
            seen.add(digest)
            if digest == request['recipientSha256']:
                for field in ('email_account_id', 'mailbox_id'):
                    if field in row:
                        require(str(row[field]) == request['mailbox'], 'mailbox_mismatch')
                state = row['sending_status']
                require(state in ('pending', 'error', 'sent', 'opened', 'clicked', 'replied',
                                  'bounced', 'unsubscribed', 'canceled'), 'unknown_recipient_status')
                matches.append(state)
    require(sequence() == snapshot, 'sequence_changed')
    require(len(matches) == 1, 'recipient_unconfirmed')
    return {'sequenceStatus': status, 'recipientStatus': matches[0], 'effectMatches': status == request['effect'],
            'singleMailbox': len(ids) == 1, 'accountMatches': True, 'senderMatches': True}


def inspect_request(request, post, clock=time.time):
    """Only private observations are returned. Even a full scan cannot establish packet identity."""
    result = {'unverified': ['operation', 'contentRevision', 'attempts', 'schedule', 'autoLaunch',
                             'suppression', 'writePermission'], 'report': None}
    try:
        expires = valid_request(request, clock())
    except (ValueError, TypeError, Stop, OverflowError):
        return dict(result, finding='invalid_or_expired_request')
    try:
        facts = observe(request, reader(post, request, clock, expires))
        result.update(facts=facts, finding='original_operation_unconfirmed')
        state = 'hunter_read'
    except Stop as exc:
        result['finding'] = str(exc)
        state = 'disconnected' if str(exc) in ('disconnected', 'missing_access') else 'unavailable'
    except TimeoutError:
        result['finding'], state = 'timeout', 'unavailable'
    except (OSError, http.client.HTTPException, AttributeError, ValueError, KeyError, TypeError, RecursionError):
        result['finding'], state = 'unsupported_response', 'unavailable'
    observed = clock()
    if observed >= expires or observed < expires - 600:
        result.pop('facts', None)
        result['finding'], state = 'stale_request', 'unavailable'
    stamp = datetime.fromtimestamp(observed, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    report = {'requestId': request['requestId'], 'observedAt': stamp, 'state': state}
    if state == 'hunter_read':
        report['facts'] = result['facts']
    result['report'] = report
    return result


def main(argv):
    if argv == ['--help']:
        print('python3 -I -B hunter-readback.py --read <request.json>')
        return 0
    if len(argv) != 2 or argv[0] != '--read':
        print('{"finding":"explicit_read_required","report":null}')
        return 2
    try:
        with open(argv[1], 'rb') as source:
            raw = source.read(8193)
        require(len(raw) <= 8192)
        request = parse(raw)
    except (OSError, ValueError, Stop, RecursionError):
        print('{"finding":"invalid_request","report":null}')
        return 2
    result = inspect_request(request, HunterMCP(os.environ.get('HUNTER_API_KEY')))
    print(json.dumps(result, separators=(',', ':')))
    return 0 if 'facts' in result else 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
