pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";

template SwapOrNot() {
    signal input in[2];
    signal input sel;
    signal output out[2];
    sel * (sel - 1) === 0;
    out[0] <== in[0] + sel * (in[1] - in[0]);
    out[1] <== in[1] + sel * (in[0] - in[1]);
}

template MerkleTreeChecker(levels) {
    signal input leaf;
    signal input root;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    component selectors[levels];
    component hashers[levels];

    for (var i = 0; i < levels; i++) {
        selectors[i] = SwapOrNot();
        if (i == 0) {
            selectors[i].in[0] <== leaf;
        } else {
            selectors[i].in[0] <== hashers[i - 1].out;
        }
        selectors[i].in[1] <== pathElements[i];
        selectors[i].sel <== pathIndices[i];

        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== selectors[i].out[0];
        hashers[i].inputs[1] <== selectors[i].out[1];
    }

    root === hashers[levels - 1].out;
}

template ShieldWithdraw(DEPTH) {
    // public
    signal input root;
    signal input nullifierHash;
    signal input amount;
    signal input recipient;
    signal input relayer;
    signal input relayerFee;
    signal input newCommitment;

    // private
    signal input commitment;
    signal input secret;
    signal input salt;
    signal input pathElements[DEPTH];
    signal input pathIndices[DEPTH];

    component commitmentHash = Poseidon(2);
    commitmentHash.inputs[0] <== secret;
    commitmentHash.inputs[1] <== salt;
    commitmentHash.out === commitment;

    component nullifier = Poseidon(1);
    nullifier.inputs[0] <== secret;
    nullifier.out === nullifierHash;

    component leafHash = Poseidon(2);
    leafHash.inputs[0] <== commitment;
    leafHash.inputs[1] <== amount;

    component tree = MerkleTreeChecker(DEPTH);
    tree.leaf <== leafHash.out;
    tree.root <== root;
    for (var i = 0; i < DEPTH; i++) {
        tree.pathElements[i] <== pathElements[i];
        tree.pathIndices[i] <== pathIndices[i];
    }
}

component main {public [root, nullifierHash, amount, recipient, relayer, relayerFee, newCommitment]} = ShieldWithdraw(20);
