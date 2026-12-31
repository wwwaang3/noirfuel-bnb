const { expect } = require('chai');
const { ethers } = require('hardhat');

const REDEEM_TYPES = {
  RedeemReceipt: [
    { name: 'commitment', type: 'bytes32' },
    { name: 'nullifier', type: 'bytes32' },
    { name: 'recipient', type: 'address' },
    { name: 'quoteHash', type: 'bytes32' },
    { name: 'salt', type: 'bytes32' },
    { name: 'complianceHash', type: 'bytes32' },
    { name: 'relayerFeeWei', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
  ],
};

async function advanceTime(seconds) {
  await ethers.provider.send('evm_increaseTime', [seconds]);
  await ethers.provider.send('evm_mine', []);
}

async function latestTimestamp() {
  const block = await ethers.provider.getBlock('latest');
  return BigInt(block.timestamp);
}

describe('NoirGasVoucherEscrow', function () {
  async function deployFixture() {
    const [sponsor, attestor, recipient, relayer, attacker] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory('NoirGasVoucherEscrow');
    const escrow = await Factory.deploy();
    await escrow.waitForDeployment();

    const network = await ethers.provider.getNetwork();
    const domain = {
      name: 'NoirGasVoucherEscrow',
      version: '1',
      chainId: network.chainId,
      verifyingContract: await escrow.getAddress(),
    };

    const buildVoucherData = async (overrides = {}) => {
      const now = await latestTimestamp();
      const nullifier = overrides.nullifier ?? ethers.hexlify(ethers.randomBytes(32));
      const nullifierHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [nullifier])
      );
      const quoteHash =
        overrides.quoteHash ??
        ethers.keccak256(ethers.toUtf8Bytes('1click:ed25519:correlation-demo-01'));
      const salt = overrides.salt ?? ethers.hexlify(ethers.randomBytes(32));
      const viewingKeyCommitment =
        overrides.viewingKeyCommitment ??
        ethers.keccak256(ethers.toUtf8Bytes('noir:ufvk-hash:session-01'));
      const policyDigest =
        overrides.policyDigest ?? ethers.keccak256(ethers.toUtf8Bytes('policy:bnb-privacy-v1'));
      const disclosureSalt = overrides.disclosureSalt ?? ethers.hexlify(ethers.randomBytes(32));
      const targetRecipient = overrides.recipient ?? recipient.address;
      const amountWei = overrides.amountWei ?? ethers.parseEther('0.15');
      const relayerFeeWei = overrides.relayerFeeWei ?? ethers.parseEther('0.0015'); // 1%
      const expiresAt = overrides.expiresAt ?? now + 3600n;
      const deadline = overrides.deadline ?? now + 1800n;

      const commitment = await escrow.computeCommitment(
        nullifierHash,
        targetRecipient,
        quoteHash,
        salt
      );
      const complianceHash = await escrow.computeComplianceHash(
        quoteHash,
        viewingKeyCommitment,
        policyDigest,
        disclosureSalt
      );

      return {
        nullifier,
        nullifierHash,
        quoteHash,
        salt,
        viewingKeyCommitment,
        policyDigest,
        disclosureSalt,
        recipient: targetRecipient,
        amountWei,
        relayerFeeWei,
        expiresAt,
        deadline,
        commitment,
        complianceHash,
      };
    };

    const signReceipt = async (signer, receipt) => {
      return signer.signTypedData(domain, REDEEM_TYPES, receipt);
    };

    return {
      escrow,
      domain,
      sponsor,
      attestor,
      recipient,
      relayer,
      attacker,
      buildVoucherData,
      signReceipt,
    };
  }

  it('1. exposes EIP-712 domain separator and protocol guardrails', async function () {
    const { escrow } = await deployFixture();
    const sep = await escrow.domainSeparator();
    expect(sep).to.match(/^0x[0-9a-f]{64}$/i);
    expect(await escrow.MIN_TTL()).to.equal(300n);
    expect(await escrow.MAX_TTL()).to.equal(30n * 24n * 3600n);
    expect(await escrow.MAX_RELAYER_FEE_BPS()).to.equal(500n);
  });

  it('2. happy path: commits opaque voucher and redeems via EIP-712 relayer receipt', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();

    const commitTx = await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    await expect(commitTx)
      .to.emit(escrow, 'VoucherCommitted')
      .withArgs(d.commitment, sponsor.address, attestor.address, d.amountWei, d.expiresAt, d.complianceHash);

    // Confirm zero plaintext recipient/ZEC memo leaked in event args
    const commitReceipt = await commitTx.wait();
    const eventArgs = commitReceipt.logs[0].args;
    expect(JSON.stringify(eventArgs.map((x) => x.toString())).toLowerCase()).to.not.include(
      recipient.address.toLowerCase()
    );
    expect(JSON.stringify(eventArgs.map((x) => x.toString())).toLowerCase()).to.not.include('u1');

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: d.recipient,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = await signReceipt(attestor, receipt);

    const recipientBefore = await ethers.provider.getBalance(recipient.address);
    const relayerBefore = await ethers.provider.getBalance(relayer.address);
    const redeemTx = await escrow.connect(relayer).redeemVoucherBySig(receipt, sig);
    const redeemRes = await redeemTx.wait();
    const relayerGasCost = redeemRes.gasUsed * redeemRes.gasPrice;

    const expectedPayout = d.amountWei - d.relayerFeeWei;
    await expect(redeemTx)
      .to.emit(escrow, 'VoucherRedeemed')
      .withArgs(
        d.commitment,
        d.nullifierHash,
        recipient.address,
        expectedPayout,
        d.relayerFeeWei,
        relayer.address,
        d.complianceHash
      );

    expect(await ethers.provider.getBalance(recipient.address)).to.equal(
      recipientBefore + expectedPayout
    );
    expect(await ethers.provider.getBalance(relayer.address)).to.equal(
      relayerBefore + d.relayerFeeWei - relayerGasCost
    );
    expect(await escrow.nullifierUsed(d.nullifier)).to.equal(true);
    expect(await escrow.attestorNonces(attestor.address)).to.equal(1n);
    expect(await escrow.totalCommittedCount()).to.equal(1n);
    expect(await escrow.totalRedeemedCount()).to.equal(1n);

    const stored = await escrow.getVoucher(d.commitment);
    expect(stored.status).to.equal(2n); // Redeemed
  });

  it('3. defaults attestor to sponsor when zero address is supplied', async function () {
    const { escrow, sponsor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData({ relayerFeeWei: 0n });

    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, ethers.ZeroAddress, {
        value: d.amountWei,
      });

    const stored = await escrow.getVoucher(d.commitment);
    expect(stored.attestor).to.equal(sponsor.address);

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: 0n,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = await signReceipt(sponsor, receipt);
    await expect(escrow.connect(relayer).redeemVoucherBySig(receipt, sig)).to.emit(
      escrow,
      'VoucherRedeemed'
    );
  });

  it('4. prevents double-spend on same voucher and nullifier reuse across vouchers', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d1 = await buildVoucherData();

    await escrow
      .connect(sponsor)
      .commitVoucher(d1.commitment, d1.complianceHash, d1.expiresAt, attestor.address, {
        value: d1.amountWei,
      });

    // Duplicate commitment blocked
    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d1.commitment, d1.complianceHash, d1.expiresAt, attestor.address, {
          value: d1.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'VoucherAlreadyExists');

    const r1 = {
      commitment: d1.commitment,
      nullifier: d1.nullifier,
      recipient: recipient.address,
      quoteHash: d1.quoteHash,
      salt: d1.salt,
      complianceHash: d1.complianceHash,
      relayerFeeWei: d1.relayerFeeWei,
      deadline: d1.deadline,
      nonce: 0n,
    };
    const sig1 = await signReceipt(attestor, r1);
    await escrow.connect(relayer).redeemVoucherBySig(r1, sig1);

    // Replaying same voucher fails
    await expect(escrow.connect(relayer).redeemVoucherBySig(r1, sig1))
      .to.be.revertedWithCustomError(escrow, 'VoucherNotCommitted')
      .withArgs(2n);

    // New voucher reusing spent nullifier with fresh salt MUST revert NullifierAlreadyUsed
    const d2 = await buildVoucherData({ nullifier: d1.nullifier });
    await escrow
      .connect(sponsor)
      .commitVoucher(d2.commitment, d2.complianceHash, d2.expiresAt, attestor.address, {
        value: d2.amountWei,
      });
    const r2 = {
      commitment: d2.commitment,
      nullifier: d1.nullifier,
      recipient: recipient.address,
      quoteHash: d2.quoteHash,
      salt: d2.salt,
      complianceHash: d2.complianceHash,
      relayerFeeWei: d2.relayerFeeWei,
      deadline: d2.deadline,
      nonce: 1n,
    };
    const sig2 = await signReceipt(attestor, r2);
    await expect(escrow.connect(relayer).redeemVoucherBySig(r2, sig2)).to.be.revertedWithCustomError(
      escrow,
      'NullifierAlreadyUsed'
    );
  });

  it('5. blocks early refund, blocks expired redeem, and permissionlessly refunds sponsor on expiry', async function () {
    const { escrow, sponsor, attestor, relayer, recipient, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();

    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    await expect(
      escrow.connect(relayer).refundExpiredVoucher(d.commitment)
    ).to.be.revertedWithCustomError(escrow, 'VoucherNotExpired');

    await advanceTime(3605);

    const lateReceipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: (await latestTimestamp()) + 600n,
      nonce: 0n,
    };
    const lateSig = await signReceipt(attestor, lateReceipt);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(lateReceipt, lateSig)
    ).to.be.revertedWithCustomError(escrow, 'VoucherExpired');

    const sponsorBefore = await ethers.provider.getBalance(sponsor.address);
    await expect(escrow.connect(relayer).refundExpiredVoucher(d.commitment))
      .to.emit(escrow, 'VoucherRefunded')
      .withArgs(d.commitment, sponsor.address, d.amountWei);
    expect(await ethers.provider.getBalance(sponsor.address)).to.equal(sponsorBefore + d.amountWei);
    expect(await escrow.totalRefundedCount()).to.equal(1n);

    // Second refund fails
    await expect(escrow.connect(relayer).refundExpiredVoucher(d.commitment))
      .to.be.revertedWithCustomError(escrow, 'VoucherNotCommitted')
      .withArgs(3n);
  });

  it('6. rejects bad signature, tampered recipient, wrong complianceHash, wrong nonce, expired deadline, and excessive fee', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, attacker, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();

    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const baseReceipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };

    // Bad signer (attacker instead of attestor)
    const badSig = await signReceipt(attacker, baseReceipt);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(baseReceipt, badSig)
    ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');

    // Tampered recipient (redirect attack)
    const tamperedRec = { ...baseReceipt, recipient: attacker.address };
    const tamperedSig = await signReceipt(attestor, tamperedRec);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(tamperedRec, tamperedSig)
    ).to.be.revertedWithCustomError(escrow, 'CommitmentMismatch');

    // Wrong complianceHash
    const badComp = { ...baseReceipt, complianceHash: ethers.hexlify(ethers.randomBytes(32)) };
    const badCompSig = await signReceipt(attestor, badComp);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(badComp, badCompSig)
    ).to.be.revertedWithCustomError(escrow, 'ComplianceHashMismatch');

    // Wrong nonce
    const badNonce = { ...baseReceipt, nonce: 7n };
    const badNonceSig = await signReceipt(attestor, badNonce);
    await expect(escrow.connect(relayer).redeemVoucherBySig(badNonce, badNonceSig))
      .to.be.revertedWithCustomError(escrow, 'InvalidNonce')
      .withArgs(0n, 7n);

    // Excessive relayer fee (> 5%)
    const highFee = { ...baseReceipt, relayerFeeWei: ethers.parseEther('0.01') };
    const highFeeSig = await signReceipt(attestor, highFee);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(highFee, highFeeSig)
    ).to.be.revertedWithCustomError(escrow, 'RelayerFeeTooHigh');

    // Expired signature deadline
    const expiredSigReceipt = { ...baseReceipt, deadline: (await latestTimestamp()) - 1n };
    const expiredSig = await signReceipt(attestor, expiredSigReceipt);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(expiredSigReceipt, expiredSig)
    ).to.be.revertedWithCustomError(escrow, 'SignatureExpired');
  });

  it('7. verifies selective compliance disclosure hash accurately without on-chain plaintext', async function () {
    const { escrow, sponsor, attestor, buildVoucherData } = await deployFixture();
    const d = await buildVoucherData();

    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    expect(
      await escrow.verifyComplianceDisclosure(
        d.commitment,
        d.quoteHash,
        d.viewingKeyCommitment,
        d.policyDigest,
        d.disclosureSalt
      )
    ).to.equal(true);

    expect(
      await escrow.verifyComplianceDisclosure(
        d.commitment,
        d.quoteHash,
        ethers.keccak256(ethers.toUtf8Bytes('wrong-viewing-key')),
        d.policyDigest,
        d.disclosureSalt
      )
    ).to.equal(false);

    expect(
      await escrow.verifyComplianceDisclosure(
        ethers.hexlify(ethers.randomBytes(32)),
        d.quoteHash,
        d.viewingKeyCommitment,
        d.policyDigest,
        d.disclosureSalt
      )
    ).to.equal(false);
  });

  it('8. enforces commitVoucher input guards (value, commitment, complianceHash, TTL)', async function () {
    const { escrow, sponsor, attestor, buildVoucherData } = await deployFixture();
    const d = await buildVoucherData();
    const now = await latestTimestamp();

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
          value: 0n,
        })
    ).to.be.revertedWithCustomError(escrow, 'ZeroValue');

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(ethers.ZeroHash, d.complianceHash, d.expiresAt, attestor.address, {
          value: d.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidCommitment');

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, ethers.ZeroHash, d.expiresAt, attestor.address, {
          value: d.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidComplianceHash');

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, d.complianceHash, now + 60n, attestor.address, {
          value: d.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidExpiry');

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, d.complianceHash, now + 31n * 24n * 3600n, attestor.address, {
          value: d.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidExpiry');
  });

  // --- Hardened Adversarial Security Suite (Tests 9..26) ---

  it('9. rejects high-s malleable EIP-712 signatures (low-s enforcement)', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = ethers.Signature.from(await signReceipt(attestor, receipt));
    const SECP256K1_N =
      0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = SECP256K1_N - BigInt(sig.s);
    const flippedV = sig.v === 27 ? 28 : 27;
    const malleableSig = ethers.concat([
      sig.r,
      ethers.toBeHex(highS, 32),
      new Uint8Array([flippedV]),
    ]);

    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, malleableSig)
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignatureS');
  });

  it('10. rejects 64-byte ERC-2098 compact and truncated/extended signatures', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = ethers.Signature.from(await signReceipt(attestor, receipt));
    const compact64 = sig.compactSerialized;
    const extended66 = ethers.concat([sig.serialized, '0x00']);

    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, compact64)
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignatureLength');
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, extended66)
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignatureLength');
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, '0x1234')
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignatureLength');
  });

  it('11. rejects invalid v value bytes in ECDSA signature', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = ethers.Signature.from(await signReceipt(attestor, receipt));
    const badV26 = ethers.concat([sig.r, sig.s, new Uint8Array([26])]);
    const badV29 = ethers.concat([sig.r, sig.s, new Uint8Array([29])]);

    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, badV26)
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignature');
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, badV29)
    ).to.be.revertedWithCustomError(escrow, 'ECDSAInvalidSignature');
  });

  it('12. blocks cross-chain EIP-712 replay (chainId 56 signature rejected on 31337)', async function () {
    const { escrow, domain, sponsor, attestor, recipient, relayer, buildVoucherData } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const bscDomain = { ...domain, chainId: 56n };
    const crossChainSig = await attestor.signTypedData(bscDomain, REDEEM_TYPES, receipt);

    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, crossChainSig)
    ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
  });

  it('13. blocks cross-contract EIP-712 replay across two deployed escrow instances', async function () {
    const { escrow, domain, sponsor, attestor, recipient, relayer, buildVoucherData } =
      await deployFixture();
    const Factory = await ethers.getContractFactory('NoirGasVoucherEscrow');
    const escrow2 = await Factory.deploy();
    await escrow2.waitForDeployment();
    expect(await escrow.domainSeparator()).to.not.equal(await escrow2.domainSeparator());

    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const wrongContractDomain = { ...domain, verifyingContract: await escrow2.getAddress() };
    const wrongContractSig = await attestor.signTypedData(
      wrongContractDomain,
      REDEEM_TYPES,
      receipt
    );

    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, wrongContractSig)
    ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
  });

  it('14. neutralizes reentrancy attempt against redeemVoucherBySig from recipient fallback', async function () {
    const { escrow, sponsor, attestor, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const AttackerFactory = await ethers.getContractFactory('ReentrantRedeemAttacker');
    const evilRecipient = await AttackerFactory.deploy(await escrow.getAddress());
    await evilRecipient.waitForDeployment();

    const d = await buildVoucherData({ recipient: await evilRecipient.getAddress() });
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: await evilRecipient.getAddress(),
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = await signReceipt(attestor, receipt);
    await evilRecipient.arm(receipt, sig);

    await escrow.connect(relayer).redeemVoucherBySig(receipt, sig);
    expect(await evilRecipient.reenterAttempted()).to.equal(true);
    expect(await evilRecipient.reenterSucceeded()).to.equal(false);
    expect(await escrow.totalRedeemedCount()).to.equal(1n);
    expect((await escrow.getVoucher(d.commitment)).status).to.equal(2n);
  });

  it('15. neutralizes reentrancy attempt against refundExpiredVoucher from sponsor fallback', async function () {
    const { escrow, attestor, relayer, buildVoucherData } = await deployFixture();
    const AttackerFactory = await ethers.getContractFactory('ReentrantRefundAttacker');
    const evilSponsor = await AttackerFactory.deploy(await escrow.getAddress());
    await evilSponsor.waitForDeployment();

    const d = await buildVoucherData();
    await evilSponsor.commit(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
      value: d.amountWei,
    });

    await advanceTime(3605);
    await escrow.connect(relayer).refundExpiredVoucher(d.commitment);

    expect(await evilSponsor.reenterAttempted()).to.equal(true);
    expect(await evilSponsor.reenterSucceeded()).to.equal(false);
    expect(await escrow.totalRefundedCount()).to.equal(1n);
    expect(await ethers.provider.getBalance(await evilSponsor.getAddress())).to.equal(d.amountWei);
  });

  it('16. atomically reverts redeem if relayer contract rejects relayer fee', async function () {
    const { escrow, sponsor, attestor, recipient, buildVoucherData, signReceipt } =
      await deployFixture();
    const RevFactory = await ethers.getContractFactory('RevertingReceiver');
    const badRelayer = await RevFactory.deploy();
    await badRelayer.waitForDeployment();

    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = await signReceipt(attestor, receipt);

    await expect(
      badRelayer.relayRedeem(await escrow.getAddress(), receipt, sig)
    ).to.be.revertedWithCustomError(escrow, 'NativeTransferFailed');
    expect((await escrow.getVoucher(d.commitment)).status).to.equal(1n);
    expect(await escrow.nullifierUsed(d.nullifier)).to.equal(false);
    expect(await escrow.attestorNonces(attestor.address)).to.equal(0n);
  });

  it('17. allows exact 500 bps relayer fee ceiling and rejects maxFee + 1 wei', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const amountWei = ethers.parseEther('1.0');
    const maxFee = (amountWei * 500n) / 10_000n;
    const d = await buildVoucherData({ amountWei, relayerFeeWei: maxFee });
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: amountWei,
      });

    const baseReceipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: maxFee + 1n,
      deadline: d.deadline,
      nonce: 0n,
    };
    await expect(
      escrow
        .connect(relayer)
        .redeemVoucherBySig(baseReceipt, await signReceipt(attestor, baseReceipt))
    ).to.be.revertedWithCustomError(escrow, 'RelayerFeeTooHigh');

    const okReceipt = { ...baseReceipt, relayerFeeWei: maxFee };
    const recipientBefore = await ethers.provider.getBalance(recipient.address);
    await escrow
      .connect(relayer)
      .redeemVoucherBySig(okReceipt, await signReceipt(attestor, okReceipt));
    expect(await ethers.provider.getBalance(recipient.address)).to.equal(
      recipientBefore + amountWei - maxFee
    );
  });

  it('18. supports self-relay (recipient == msg.sender) with exact balance preservation', async function () {
    const { escrow, sponsor, attestor, recipient, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const before = await ethers.provider.getBalance(recipient.address);
    const tx = await escrow
      .connect(recipient)
      .redeemVoucherBySig(receipt, await signReceipt(attestor, receipt));
    const rc = await tx.wait();
    const gas = rc.gasUsed * rc.gasPrice;
    expect(await ethers.provider.getBalance(recipient.address)).to.equal(
      before + d.amountWei - gas
    );
  });

  it('19. enforces exact expiry timestamp boundary with zero redeem/refund overlap', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    // Advance to expiresAt - 1 (refund still blocked)
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(d.expiresAt - 1n)]);
    await expect(
      escrow.connect(relayer).refundExpiredVoucher(d.commitment)
    ).to.be.revertedWithCustomError(escrow, 'VoucherNotExpired');

    // Exact expiresAt: redeem MUST revert VoucherExpired
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(d.expiresAt)]);
    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.expiresAt + 600n,
      nonce: 0n,
    };
    const sig = await signReceipt(attestor, receipt);
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(receipt, sig)
    ).to.be.revertedWithCustomError(escrow, 'VoucherExpired');

    // Exact expiresAt + 1: refund succeeds
    await expect(escrow.connect(relayer).refundExpiredVoucher(d.commitment)).to.emit(
      escrow,
      'VoucherRefunded'
    );
  });

  it('20. enforces MIN_TTL (5m) and MAX_TTL (30d) exact boundaries', async function () {
    const { escrow, sponsor, attestor, buildVoucherData } = await deployFixture();
    const now = await latestTimestamp();
    const d1 = await buildVoucherData();
    const d2 = await buildVoucherData();

    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(now + 10n)]);
    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d1.commitment, d1.complianceHash, now + 10n + 299n, attestor.address, {
          value: d1.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidExpiry');

    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(now + 11n)]);
    await escrow
      .connect(sponsor)
      .commitVoucher(d1.commitment, d1.complianceHash, now + 11n + 300n, attestor.address, {
        value: d1.amountWei,
      });

    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(now + 12n)]);
    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(
          d2.commitment,
          d2.complianceHash,
          now + 12n + 30n * 24n * 3600n + 1n,
          attestor.address,
          { value: d2.amountWei }
        )
    ).to.be.revertedWithCustomError(escrow, 'InvalidExpiry');

    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(now + 13n)]);
    await escrow
      .connect(sponsor)
      .commitVoucher(
        d2.commitment,
        d2.complianceHash,
        now + 13n + 30n * 24n * 3600n,
        attestor.address,
        { value: d2.amountWei }
      );
  });

  it('21. rejects attestor == address(this) and msg.value > uint128.max', async function () {
    const { escrow, sponsor, buildVoucherData } = await deployFixture();
    const d = await buildVoucherData();
    const escrowAddr = await escrow.getAddress();

    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, escrowAddr, {
          value: d.amountWei,
        })
    ).to.be.revertedWithCustomError(escrow, 'InvalidAttestor');

    const tooLarge = (1n << 128n);
    await ethers.provider.send('hardhat_setBalance', [
      sponsor.address,
      ethers.toBeHex(tooLarge + ethers.parseEther('10')),
    ]);
    await expect(
      escrow
        .connect(sponsor)
        .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, sponsor.address, {
          value: tooLarge,
        })
    ).to.be.revertedWithCustomError(escrow, 'ValueTooLarge');
  });

  it('22. rejects zero recipient, zero nullifier, unknown commitment, and redeeming refunded voucher', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();

    const zeroRec = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: ethers.ZeroAddress,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: 0n,
      deadline: d.deadline,
      nonce: 0n,
    };
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(zeroRec, '0x' + '00'.repeat(65))
    ).to.be.revertedWithCustomError(escrow, 'InvalidRecipient');

    const zeroNull = { ...zeroRec, recipient: recipient.address, nullifier: ethers.ZeroHash };
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(zeroNull, '0x' + '00'.repeat(65))
    ).to.be.revertedWithCustomError(escrow, 'InvalidNullifier');

    const missing = { ...zeroRec, recipient: recipient.address };
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(missing, '0x' + '00'.repeat(65))
    ).to.be.revertedWithCustomError(escrow, 'VoucherNotFound');
    await expect(
      escrow.connect(relayer).refundExpiredVoucher(d.commitment)
    ).to.be.revertedWithCustomError(escrow, 'VoucherNotFound');

    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });
    await advanceTime(3605);
    await escrow.connect(relayer).refundExpiredVoucher(d.commitment);

    const late = {
      ...missing,
      deadline: (await latestTimestamp()) + 600n,
    };
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(late, await signReceipt(attestor, late))
    )
      .to.be.revertedWithCustomError(escrow, 'VoucherNotCommitted')
      .withArgs(3n);
  });

  it('23. rescues non-payable sponsor contract funds via sponsor-only refundExpiredVoucherTo', async function () {
    const { escrow, attestor, attacker, recipient, relayer, buildVoucherData } =
      await deployFixture();
    const RevFactory = await ethers.getContractFactory('RevertingReceiver');
    const nonPayableSponsor = await RevFactory.deploy();
    await nonPayableSponsor.waitForDeployment();

    const d = await buildVoucherData();
    await nonPayableSponsor.commit(
      await escrow.getAddress(),
      d.commitment,
      d.complianceHash,
      d.expiresAt,
      attestor.address,
      { value: d.amountWei }
    );

    await advanceTime(3605);

    // Standard push refund reverts cleanly because sponsor contract rejects plain BNB
    await expect(
      escrow.connect(relayer).refundExpiredVoucher(d.commitment)
    ).to.be.revertedWithCustomError(escrow, 'NativeTransferFailed');

    // Attacker cannot redirect refund
    await expect(
      escrow.connect(attacker).refundExpiredVoucherTo(d.commitment, attacker.address)
    ).to.be.revertedWithCustomError(escrow, 'UnauthorizedSponsor');

    // Sponsor cannot refund to zero address
    await expect(
      nonPayableSponsor.callRefundTo(
        await escrow.getAddress(),
        d.commitment,
        ethers.ZeroAddress
      )
    ).to.be.revertedWithCustomError(escrow, 'InvalidRecipient');

    // Sponsor redirects expired refund cleanly to chosen receiver
    const destBefore = await ethers.provider.getBalance(recipient.address);
    await expect(
      nonPayableSponsor.callRefundTo(
        await escrow.getAddress(),
        d.commitment,
        recipient.address
      )
    )
      .to.emit(escrow, 'VoucherRefunded')
      .withArgs(d.commitment, recipient.address, d.amountWei);
    expect(await ethers.provider.getBalance(recipient.address)).to.equal(
      destBefore + d.amountWei
    );
    expect(await escrow.totalRefundedCount()).to.equal(1n);
  });

  it('24. ignores force-fed native BNB so payouts strictly track v.amountWei', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    // Simulate selfdestruct/coinbase force-feed of +5 BNB
    const escrowAddr = await escrow.getAddress();
    const extraBnb = ethers.parseEther('5.0');
    await ethers.provider.send('hardhat_setBalance', [
      escrowAddr,
      ethers.toBeHex(d.amountWei + extraBnb),
    ]);

    const receipt = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: 0n,
      deadline: d.deadline,
      nonce: 0n,
    };
    const before = await ethers.provider.getBalance(recipient.address);
    await escrow
      .connect(relayer)
      .redeemVoucherBySig(receipt, await signReceipt(attestor, receipt));
    expect(await ethers.provider.getBalance(recipient.address)).to.equal(before + d.amountWei);
    expect(await ethers.provider.getBalance(escrowAddr)).to.equal(extraBnb);
  });

  it('25. tracks sequential attestor nonces across multiple vouchers and rejects stale nonce replay', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d1 = await buildVoucherData({ relayerFeeWei: 0n });
    const d2 = await buildVoucherData({ relayerFeeWei: 0n });

    await escrow
      .connect(sponsor)
      .commitVoucher(d1.commitment, d1.complianceHash, d1.expiresAt, attestor.address, {
        value: d1.amountWei,
      });
    await escrow
      .connect(sponsor)
      .commitVoucher(d2.commitment, d2.complianceHash, d2.expiresAt, attestor.address, {
        value: d2.amountWei,
      });

    const r1 = {
      commitment: d1.commitment,
      nullifier: d1.nullifier,
      recipient: recipient.address,
      quoteHash: d1.quoteHash,
      salt: d1.salt,
      complianceHash: d1.complianceHash,
      relayerFeeWei: 0n,
      deadline: d1.deadline,
      nonce: 0n,
    };
    const r2Stale = {
      commitment: d2.commitment,
      nullifier: d2.nullifier,
      recipient: recipient.address,
      quoteHash: d2.quoteHash,
      salt: d2.salt,
      complianceHash: d2.complianceHash,
      relayerFeeWei: 0n,
      deadline: d2.deadline,
      nonce: 0n,
    };

    await escrow.connect(relayer).redeemVoucherBySig(r1, await signReceipt(attestor, r1));
    await expect(
      escrow.connect(relayer).redeemVoucherBySig(r2Stale, await signReceipt(attestor, r2Stale))
    )
      .to.be.revertedWithCustomError(escrow, 'InvalidNonce')
      .withArgs(1n, 0n);

    const r2Valid = { ...r2Stale, nonce: 1n };
    await escrow.connect(relayer).redeemVoucherBySig(r2Valid, await signReceipt(attestor, r2Valid));
    expect(await escrow.attestorNonces(attestor.address)).to.equal(2n);
    expect(await escrow.totalRedeemedCount()).to.equal(2n);
  });

  it('26. rejects tampered salt, quoteHash, relayerFeeWei, and deadline against original signature', async function () {
    const { escrow, sponsor, attestor, recipient, relayer, buildVoucherData, signReceipt } =
      await deployFixture();
    const d = await buildVoucherData();
    await escrow
      .connect(sponsor)
      .commitVoucher(d.commitment, d.complianceHash, d.expiresAt, attestor.address, {
        value: d.amountWei,
      });

    const r = {
      commitment: d.commitment,
      nullifier: d.nullifier,
      recipient: recipient.address,
      quoteHash: d.quoteHash,
      salt: d.salt,
      complianceHash: d.complianceHash,
      relayerFeeWei: d.relayerFeeWei,
      deadline: d.deadline,
      nonce: 0n,
    };
    const sig = await signReceipt(attestor, r);

    await expect(
      escrow.connect(relayer).redeemVoucherBySig({ ...r, salt: ethers.hexlify(ethers.randomBytes(32)) }, sig)
    ).to.be.revertedWithCustomError(escrow, 'CommitmentMismatch');
    await expect(
      escrow
        .connect(relayer)
        .redeemVoucherBySig({ ...r, quoteHash: ethers.hexlify(ethers.randomBytes(32)) }, sig)
    ).to.be.revertedWithCustomError(escrow, 'CommitmentMismatch');
    await expect(
      escrow.connect(relayer).redeemVoucherBySig({ ...r, relayerFeeWei: d.relayerFeeWei + 1n }, sig)
    ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
    await expect(
      escrow.connect(relayer).redeemVoucherBySig({ ...r, deadline: d.deadline + 1n }, sig)
    ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
  });
});
