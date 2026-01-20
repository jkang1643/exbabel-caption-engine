#!/bin/bash
# PR2 Repository Setup Script
# This script helps you create the GitHub repository and push the initial commit

set -e

echo "==================================="
echo "PR2: GitHub Repository Setup"
echo "==================================="
echo ""

# Check if we're in the right directory
if [ ! -f "package.json" ]; then
    echo "Error: package.json not found. Please run this script from /tmp/exbabel-caption-engine"
    exit 1
fi

echo "✓ Found package.json"
echo ""

# Prompt for GitHub organization/username
read -p "Enter your GitHub username or organization name: " GITHUB_ORG

if [ -z "$GITHUB_ORG" ]; then
    echo "Error: GitHub organization/username cannot be empty"
    exit 1
fi

echo ""
echo "Repository will be created at: https://github.com/$GITHUB_ORG/exbabel-caption-engine"
echo ""
read -p "Continue? (y/n) " -n 1 -r
echo ""

if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Aborted."
    exit 1
fi

# Update package.json with correct repository URL
echo "Updating package.json with repository URL..."
sed -i "s|https://github.com/your-org/exbabel-caption-engine.git|https://github.com/$GITHUB_ORG/exbabel-caption-engine.git|g" package.json
echo "✓ Updated package.json"
echo ""

# Initialize git repository
echo "Initializing git repository..."
git init
git add .
git commit -m "Initial commit: @exbabel/caption-engine v0.1.0

- Framework-agnostic caption client engine
- Extracted from web app for multi-platform use
- Includes WebSocket injection for Node.js/Electron
- Full test coverage (10/10 tests passing)
- CI/CD workflows for testing and publishing"

echo "✓ Git repository initialized"
echo ""

# Instructions for creating GitHub repo
echo "==================================="
echo "NEXT STEPS:"
echo "==================================="
echo ""
echo "1. Create a new GitHub repository:"
echo "   - Go to: https://github.com/new"
echo "   - Repository name: exbabel-caption-engine"
echo "   - Description: Framework-agnostic caption client engine for real-time translation apps"
echo "   - Visibility: Private (or Public)"
echo "   - DO NOT initialize with README, .gitignore, or license"
echo ""
echo "2. After creating the repository, run these commands:"
echo ""
echo "   git remote add origin https://github.com/$GITHUB_ORG/exbabel-caption-engine.git"
echo "   git branch -M main"
echo "   git push -u origin main"
echo ""
echo "3. Verify GitHub Actions workflows are enabled in repository settings"
echo ""
echo "4. To publish v0.1.0, create and push a tag:"
echo ""
echo "   git tag v0.1.0"
echo "   git push origin v0.1.0"
echo ""
echo "==================================="
