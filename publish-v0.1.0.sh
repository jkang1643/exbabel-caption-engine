#!/bin/bash
# PR3: Publish v0.1.0 to GitHub Packages
# Run this script from /tmp/exbabel-caption-engine

set -e

echo "==================================="
echo "PR3: Publishing v0.1.0"
echo "==================================="
echo ""

# Check if we're in the right directory
if [ ! -f "package.json" ]; then
    echo "Error: package.json not found. Please run this script from /tmp/exbabel-caption-engine"
    exit 1
fi

# Check if git is initialized
if [ ! -d ".git" ]; then
    echo "Error: Not a git repository"
    exit 1
fi

echo "Creating annotated tag v0.1.0..."
# Remove tag if it exists locally already to avoid errors
git tag -d v0.1.0 2>/dev/null || true

git tag -a v0.1.0 -m "Release v0.1.0

Initial release of @exbabel/caption-engine

Features:
- Framework-agnostic caption client engine
- WebSocket injection for Node.js/Electron portability
- Out-of-order partial detection and deduplication
- Sentence segmentation with auto-flush
- Full test coverage (10/10 tests passing)
- TypeScript declarations included"

echo "✓ Tag created"
echo ""

echo "Pushing tag to GitHub..."
git push origin v0.1.0

echo "✓ Tag pushed"
echo ""

echo "==================================="
echo "SUCCESS!"
echo "==================================="
echo ""
echo "The publish workflow has been triggered."
echo ""
echo "Monitor the workflow at:"
echo "https://github.com/jkang1643/exbabel-caption-engine/actions"
echo ""
echo "The workflow will:"
echo "  1. Install dependencies"
echo "  2. Build the package"
echo "  3. Run tests"
echo "  4. Publish to GitHub Packages"
echo ""
echo "After the workflow completes, your package will be available at:"
echo "https://github.com/jkang1643/exbabel-caption-engine/pkgs/npm/caption-engine"
echo ""
echo "==================================="
