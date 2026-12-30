// Test-only settings, so code that signs things (unsubscribe links) can run.
process.env.UNSUBSCRIBE_SECRET = process.env.UNSUBSCRIBE_SECRET || 'test-unsubscribe-secret';
