import { afterEach, describe, expect, it } from 'vitest';
import { initializeStackRegistry, matchStackTool, STACK_REGISTRY, type StackTool } from './stackRegistry';

/**
 * initializeStackRegistry swaps the compiled-in registry for the synced
 * catalog IN PLACE — these tests pin the two properties everything rests on:
 * existing import bindings see the new content, and junk can never empty the
 * registry (the compiled-in copy is the offline fallback).
 */

const pristine = [...STACK_REGISTRY];

afterEach(() => {
  STACK_REGISTRY.splice(0, STACK_REGISTRY.length, ...pristine);
});

const syncedTool: StackTool = {
  id: 'test-tool',
  displayName: 'Test Tool',
  url: 'https://example.test',
  triggerKeywords: ['frobnicate the widgets'],
  whyWePickThis: 'Because the test says so.',
  knowledgeBrief: 'A tool that exists only in this test.',
};

describe('initializeStackRegistry', () => {
  it('replaces the registry in place so matchStackTool sees synced content', () => {
    initializeStackRegistry([syncedTool]);
    expect(STACK_REGISTRY).toHaveLength(1);
    expect(matchStackTool('please frobnicate the widgets for me')?.id).toBe('test-tool');
    expect(matchStackTool('help me deploy my website')).toBeNull();
  });

  it('keeps the compiled-in registry on empty, null, or malformed payloads', () => {
    initializeStackRegistry([]);
    initializeStackRegistry(null);
    initializeStackRegistry(undefined);
    initializeStackRegistry([{ id: 'broken' } as unknown as StackTool]);
    expect(STACK_REGISTRY).toEqual(pristine);
    expect(matchStackTool('help me deploy my website')?.id).toBe('vercel');
  });

  it('drops malformed entries but keeps valid ones from the same payload', () => {
    initializeStackRegistry([syncedTool, { id: 'broken' } as unknown as StackTool]);
    expect(STACK_REGISTRY.map((tool) => tool.id)).toEqual(['test-tool']);
  });
});
