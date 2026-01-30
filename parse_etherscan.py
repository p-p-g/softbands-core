#!/usr/bin/env python3
"""
Script to parse Etherscan API response and create source code files/directories
"""

import json
import os
from pathlib import Path


def parse_etherscan_response(response_file: str, output_dir: str = "extracted_source"):
    """
    Parse Etherscan API response and extract source code files
    
    Args:
        response_file: Path to the response.txt file
        output_dir: Directory where to extract the source files
    """
    
    # Read the response file
    print(f"Reading {response_file}...")
    with open(response_file, 'r', encoding='utf-8') as f:
        response_data = json.load(f)
    
    # Extract the SourceCode from the result
    if 'result' not in response_data or not response_data['result']:
        print("Error: No result found in response")
        return
    
    source_code_str = response_data['result'][0]['SourceCode']
    
    # The SourceCode is a JSON string wrapped in double braces {{...}}
    # Remove the outer braces
    if source_code_str.startswith('{{') and source_code_str.endswith('}}'):
        source_code_str = source_code_str[1:-1]  # Remove outer braces
    
    # Parse the inner JSON
    print("Parsing source code structure...")
    source_data = json.loads(source_code_str)
    
    # Extract sources
    sources = source_data.get('sources', {})
    
    if not sources:
        print("Error: No sources found in SourceCode")
        return
    
    # Create output directory
    output_path = Path(output_dir)
    output_path.mkdir(exist_ok=True)
    
    print(f"\nExtracting {len(sources)} files to '{output_dir}'...\n")
    
    # Create files and directories
    for file_path, file_data in sources.items():
        # Get the content
        content = file_data.get('content', '')
        
        # Full path for the file
        full_path = output_path / file_path
        
        # Create parent directories
        full_path.parent.mkdir(parents=True, exist_ok=True)
        
        # Write the file
        with open(full_path, 'w', encoding='utf-8') as f:
            f.write(content)
        
        print(f"✓ Created: {file_path}")
    
    print(f"\n✅ Successfully extracted {len(sources)} files to '{output_dir}/'")
    
    # Print summary
    print("\n📊 Summary:")
    print(f"  - Language: {source_data.get('language', 'Unknown')}")
    print(f"  - Total files: {len(sources)}")
    
    # Print directory structure overview
    print("\n📁 Top-level directories created:")
    top_dirs = set()
    for file_path in sources.keys():
        top_dir = file_path.split('/')[0]
        top_dirs.add(top_dir)
    
    for dir_name in sorted(top_dirs):
        count = sum(1 for fp in sources.keys() if fp.startswith(dir_name + '/'))
        print(f"  - {dir_name}/ ({count} files)")


if __name__ == "__main__":
    # Parse the response file
    response_file = "example/response.txt"
    output_directory = "extracted_contracts"
    
    if not os.path.exists(response_file):
        print(f"Error: {response_file} not found!")
        exit(1)
    
    parse_etherscan_response(response_file, output_directory)
