import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { changePageAddress } from './page-address';

const location = { pathname: '/day', search: '', hash: '' };
const given: string[] = [];
beforeEach(() => {
  given.length = 0;
  Object.assign(location, { pathname: '/day', search: '?character=a&remix=1&autoqueue=1', hash: '#run' });
  const history = {
    replaceState: (_state: unknown, _title: string, href: string) => {
      given.push(href);
      const url = new URL(href, 'http://localhost');
      Object.assign(location, { pathname: url.pathname, search: url.search, hash: url.hash });
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location, history } });
});
after(() => Reflect.deleteProperty(globalThis, 'window'));

describe('changePageAddress', () => {
  it('goes by the address as it is now, so what one step took off stays off', () => {
    changePageAddress({ remix: undefined, autocut: '1' });
    changePageAddress({ autoqueue: undefined });
    assert.deepEqual(given, [
      '/day?character=a&autoqueue=1&autocut=1#run',
      '/day?character=a&autocut=1#run',
    ]);
  });

  it('writes nothing when nothing changes, and no empty question mark', () => {
    changePageAddress({ starter: undefined, remix: '1' });
    assert.deepEqual(given, []);
    changePageAddress({ character: undefined, remix: undefined, autoqueue: undefined });
    assert.deepEqual(given, ['/day#run']);
  });

  it('leaves another page’s address alone', () => {
    changePageAddress({ autocut: '1' }, '/m/day');
    assert.deepEqual(given, []);
    changePageAddress({ autocut: '1' }, '/day');
    assert.equal(given.length, 1);
  });
});
