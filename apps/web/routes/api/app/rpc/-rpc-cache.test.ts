import { describe, expect, it } from 'vitest';
import { shouldDisableRpcCaching } from './$';

describe('app RPC cache control matching', () => {
  it.each([
    'https://tesselar.home.example.com/api/app/rpc/apps/getEnvVariableValue',
    'https://tesselar.home.example.com/api/app/rpc/apps/getEnvVariableValue/',
    'https://tesselar.home.example.com/api/app/rpc/apps/%67etEnvVariableValue',
    'https://tesselar.home.example.com/api/app/rpc/apps/getEnvVariableValues',
    'https://tesselar.home.example.com/api/app/rpc/apps/getEnvVariableValues/',
  ])('disables caching for %s', (url) => {
    expect(shouldDisableRpcCaching(url)).toBe(true);
  });

  it.each([
    'https://tesselar.home.example.com/api/app/rpc/apps/getApp',
    'https://tesselar.home.example.com/api/app/rpc/apps/list',
    'https://tesselar.home.example.com/api/app/rpc/apps/update',
  ])('does not disable caching for %s', (url) => {
    expect(shouldDisableRpcCaching(url)).toBe(false);
  });
});
