// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/**
 * @title PositionNFT
 * @notice ERC721 NFT representing lending positions
 * @dev Each NFT represents a unique collateral/debt position in the lending protocol
 */
contract PositionNFT {
    // ============ ERC721 Implementation ============
    
    string public constant name = "Tick Lending Position";
    string public constant symbol = "TLP";
    
    // Token ID to owner
    mapping(uint256 => address) public ownerOf;
    
    // Owner to token count
    mapping(address => uint256) public balanceOf;
    
    // Token ID to approved address
    mapping(uint256 => address) public getApproved;
    
    // Owner to operator approvals
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    
    // Next token ID to mint
    uint256 private _nextTokenId = 1;
    
    // Only the lending protocol can mint
    address public immutable lendingProtocol;
    
    // ============ Events ============
    
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    
    // ============ Constructor ============
    
    constructor(address _lendingProtocol) {
        require(_lendingProtocol != address(0), "Invalid protocol address");
        lendingProtocol = _lendingProtocol;
    }
    
    // ============ Modifiers ============
    
    modifier onlyProtocol() {
        require(msg.sender == lendingProtocol, "Only protocol can call");
        _;
    }
    
    // ============ Core Functions ============
    
    /**
     * @notice Mint a new position NFT
     * @param to Address to mint NFT to
     * @return tokenId The ID of the newly minted NFT
     */
    function mint(address to) external onlyProtocol returns (uint256 tokenId) {
        tokenId = _nextTokenId++;
        _mint(to, tokenId);
    }
    
    /**
     * @notice Burn a position NFT (when position is fully closed)
     * @param tokenId The NFT to burn
     */
    function burn(uint256 tokenId) external onlyProtocol {
        address owner = ownerOf[tokenId];
        require(owner != address(0), "Token doesn't exist");
        
        _burn(tokenId);
    }
    
    /**
     * @notice Transfer NFT from one address to another
     */
    function transferFrom(address from, address to, uint256 tokenId) external {
        require(from == ownerOf[tokenId], "From is not owner");
        require(to != address(0), "Cannot transfer to zero address");
        require(
            msg.sender == from || 
            msg.sender == getApproved[tokenId] || 
            isApprovedForAll[from][msg.sender],
            "Not authorized"
        );
        
        _transfer(from, to, tokenId);
    }
    
    /**
     * @notice Approve address to transfer specific NFT
     */
    function approve(address to, uint256 tokenId) external {
        address owner = ownerOf[tokenId];
        require(msg.sender == owner || isApprovedForAll[owner][msg.sender], "Not authorized");
        
        getApproved[tokenId] = to;
        emit Approval(owner, to, tokenId);
    }
    
    /**
     * @notice Set approval for all NFTs
     */
    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }
    
    /**
     * @notice Get next token ID that will be minted
     */
    function nextTokenId() external view returns (uint256) {
        return _nextTokenId;
    }
    
    /**
     * @notice Get total supply (number of minted NFTs)
     */
    function totalSupply() external view returns (uint256) {
        return _nextTokenId - 1;
    }
    
    // ============ Internal Functions ============
    
    function _mint(address to, uint256 tokenId) internal {
        require(to != address(0), "Mint to zero address");
        require(ownerOf[tokenId] == address(0), "Token already minted");
        
        ownerOf[tokenId] = to;
        balanceOf[to]++;
        
        emit Transfer(address(0), to, tokenId);
    }
    
    function _burn(uint256 tokenId) internal {
        address owner = ownerOf[tokenId];
        
        delete ownerOf[tokenId];
        delete getApproved[tokenId];
        balanceOf[owner]--;
        
        emit Transfer(owner, address(0), tokenId);
    }
    
    function _transfer(address from, address to, uint256 tokenId) internal {
        delete getApproved[tokenId];
        
        ownerOf[tokenId] = to;
        balanceOf[from]--;
        balanceOf[to]++;
        
        emit Transfer(from, to, tokenId);
    }
    
    // ============ ERC165 Support ============
    
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return
            interfaceId == 0x01ffc9a7 || // ERC165
            interfaceId == 0x80ac58cd;   // ERC721
    }
}
